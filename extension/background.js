const NATIVE_HOST = "com.occi.clipboard_helper";
const MAX_DIMENSION = 4096;
const FETCH_TIMEOUT_MS = 30000;
const DOWNLOAD_TIMEOUT_MS = 60000;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handler = handlers[message.action];
  if (!handler) {
    sendResponse({ success: false, error: "Unknown action" });
    return;
  }
  handler(message)
    .then((result) => sendResponse(result))
    .catch((err) => sendResponse({ success: false, error: err.message }));
  return true;
});

const handlers = {
  fetchImage: (msg) => withHiResSource(msg, fetchImage),
  downloadImage: (msg) => withHiResSource(msg, downloadImage),
  downloadGif: (msg) => downloadGif(msg.src, msg.filename),
  gifHelperStatus: async () => ({ status: await gifHelperStatus() }),
  openGifSetup: async ({ reconnect }) => {
    await chrome.tabs.create({ url: chrome.runtime.getURL("gif-setup.html") + (reconnect ? "?reconnect" : "") });
    return { success: true };
  },
};

// Try a higher-resolution source first (currently: Instagram posts), and fall
// back to the URL the content script found if resolving or fetching fails.
async function withHiResSource(msg, fn) {
  const hiRes = msg.igShortcode ? await resolveInstagramImage(msg.igShortcode) : null;
  if (hiRes) {
    try {
      const result = await fn(hiRes);
      if (result?.success) return result;
    } catch {}
  }
  return fn(msg.src);
}

const IG_EMBED_TIMEOUT_MS = 10000;
const IG_CDN_HOST = /(^|\.)(cdninstagram\.com|fbcdn\.net)$/;

// Instagram's public embed page lists the post image in a srcset (up to the
// stored resolution, typically 1080–1440px wide, uncropped).
async function resolveInstagramImage(shortcode) {
  if (!/^[A-Za-z0-9_-]{5,64}$/.test(shortcode)) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IG_EMBED_TIMEOUT_MS);

  try {
    const res = await fetch(`https://www.instagram.com/p/${shortcode}/embed/`, {
      signal: controller.signal,
      credentials: "omit",
    });
    if (!res.ok) return null;

    const tag = (await res.text()).match(/<img[^>]*EmbeddedMediaImage[^>]*>/)?.[0];
    if (!tag) return null;

    const decode = (s) => s.replace(/&amp;/g, "&");
    let best = null;
    let bestWidth = 0;

    const srcset = tag.match(/srcset="([^"]*)"/)?.[1];
    if (srcset) {
      for (const [, url, w] of decode(srcset).matchAll(/(?:^|,)\s*(\S+)\s+(\d+)w/g)) {
        if (+w > bestWidth) { best = url; bestWidth = +w; }
      }
    }
    best ??= decode(tag.match(/\ssrc="([^"]*)"/)?.[1] || "") || null;
    if (!best) return null;

    return IG_CDN_HOST.test(new URL(best).hostname) ? best : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchImage(src) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(src, { signal: controller.signal });
    if (!response.ok) throw new Error(`Fetch failed: ${response.status}`);

    const contentType = response.headers.get("content-type") || "";
    const blob = await response.blob();
    const isGif = blob.type === "image/gif" || contentType.includes("image/gif");

    if (isGif) {
      const base64 = arrayBufferToBase64(await blob.arrayBuffer());
      const nativeResult = await copyGifNative(base64);

      if (nativeResult.success) {
        return { success: true, isGif: true, copied: true };
      }

      // Native host unavailable — download using the bytes we already have.
      // Try data URL first, fall back to re-fetching from the original URL.
      let dlResult = await downloadGif(
        "data:image/gif;base64," + base64,
        sanitizeFilename(response.url, "gif")
      );

      if (!dlResult.success) {
        dlResult = await downloadGif(response.url, sanitizeFilename(response.url, "gif"));
      }

      return {
        success: true,
        isGif: true,
        copied: false,
        downloaded: dlResult.success,
        helper: await classifyHelper(nativeResult.hostError),
        error: dlResult.error,
      };
    }

    const bitmap = await createImageBitmap(blob);
    let w = bitmap.width;
    let h = bitmap.height;
    if (w > MAX_DIMENSION || h > MAX_DIMENSION) {
      const scale = MAX_DIMENSION / Math.max(w, h);
      w = Math.round(w * scale);
      h = Math.round(h * scale);
    }

    const canvas = new OffscreenCanvas(w, h);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, w, h);
    bitmap.close();

    const pngBuf = await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer();
    return { success: true, isGif: false, pngBase64: arrayBufferToBase64(pngBuf) };
  } finally {
    clearTimeout(timer);
  }
}

// hostError is set when the browser couldn't talk to the helper at all, as
// opposed to the helper answering that something went wrong.
function sendToHelper(message) {
  return new Promise((resolve) => {
    const fail = (error) => resolve({ success: false, error, hostError: error });
    try {
      chrome.runtime.sendNativeMessage(NATIVE_HOST, message, (response) => {
        if (chrome.runtime.lastError) fail(chrome.runtime.lastError.message);
        else if (!response) fail("No response");
        else resolve(response);
      });
    } catch (err) {
      fail(err.message);
    }
  });
}

function copyGifNative(base64) {
  return sendToHelper({ action: "copyGif", base64 });
}

// Helpers answer an unknown action with an error and do nothing else, so any
// answer at all means the helper is installed and allows this extension.
async function gifHelperStatus() {
  const { hostError } = await sendToHelper({ action: "ping" });
  return classifyHelper(hostError);
}

// "ready", "missing" (not installed), "mismatch" (installed, but registered for
// another extension ID) or "unavailable". The installer fixes the middle two.
async function classifyHelper(hostError) {
  if (!hostError) return "ready";
  const { os } = await chrome.runtime.getPlatformInfo();
  if (os !== "mac" && os !== "win") return "unavailable";
  if (/forbidden/i.test(hostError)) return "mismatch";
  if (/not found/i.test(hostError)) return "missing";
  return "unavailable";
}

async function downloadImage(src) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(src, { signal: controller.signal });
    if (!response.ok) throw new Error(`Fetch failed: ${response.status}`);

    const contentType = response.headers.get("content-type") || "";
    const blob = await response.blob();
    const ext = contentType.includes("gif") ? "gif"
      : contentType.includes("png") ? "png"
      : contentType.includes("webp") ? "webp"
      : "jpg";
    const filename = sanitizeFilename(response.url, ext);

    const reader = new FileReader();
    const dataUrl = await new Promise((res, rej) => {
      reader.onload = () => res(reader.result);
      reader.onerror = rej;
      reader.readAsDataURL(blob);
    });

    return downloadGif(dataUrl, filename);
  } finally {
    clearTimeout(timer);
  }
}

async function downloadGif(src, filename) {
  let id;
  try {
    id = await chrome.downloads.download({
      url: src,
      filename: filename || "image.gif",
      conflictAction: "uniquify",
    });
  } catch (err) {
    return { success: false, error: err.message };
  }

  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      chrome.downloads.onChanged.removeListener(listener);
      resolve({ success: false, error: "Download timed out" });
    }, DOWNLOAD_TIMEOUT_MS);

    function listener(delta) {
      if (delta.id !== id) return;
      if (delta.state?.current === "complete") {
        clearTimeout(timeout);
        chrome.downloads.onChanged.removeListener(listener);
        resolve({ success: true });
      } else if (delta.error) {
        clearTimeout(timeout);
        chrome.downloads.onChanged.removeListener(listener);
        resolve({ success: false, error: delta.error.current });
      }
    }

    chrome.downloads.onChanged.addListener(listener);
  });
}

function sanitizeFilename(url, defaultExt) {
  try {
    const last = new URL(url).pathname.split("/").pop();
    if (last) {
      const clean = last.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+|\.+$/g, "").substring(0, 200);
      if (clean && clean.includes(".")) return clean;
      if (clean) return clean + "." + defaultExt;
    }
  } catch {}
  return "image." + defaultExt;
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const CHUNK = 8192;
  const parts = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK)));
  }
  return btoa(parts.join(""));
}
