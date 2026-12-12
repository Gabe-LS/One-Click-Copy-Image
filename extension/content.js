(() => {
  "use strict";

  const COPY_ICON = `<svg viewBox="0 0 24 24"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/></svg>`;

  const PROXY_HOSTS = new Set(["encrypted-tbn0.gstatic.com", "encrypted-tbn1.gstatic.com", "encrypted-tbn2.gstatic.com", "encrypted-tbn3.gstatic.com"]);

  function isGoogleImagesPage() {
    const params = new URLSearchParams(window.location.search);
    return params.get("udm") === "2" || params.get("tbm") === "isch";
  }

  function isProxyUrl(src) {
    try { return PROXY_HOSTS.has(new URL(src).hostname); }
    catch { return false; }
  }

  function looksLikeGif(src) {
    try { return new URL(src).pathname.toLowerCase().endsWith(".gif"); }
    catch { return false; }
  }

  // --- Find the preview image inside a panel ---
  // The preview image is wrapped in a link to the original website.
  // Related/similar images link back to Google. Checking for an external
  // href is more fundamental than any class, role, or data attribute —
  // it reflects the core UX: "click to visit the source".

  function isExternalLink(a) {
    try { return !new URL(a.href).hostname.includes("google."); }
    catch { return false; }
  }

  function isPreviewLink(a) {
    if (isExternalLink(a)) return true;
    if (a.getAttribute("role") === "link") return true;
    return false;
  }

  function findPreviewImageInPanel(panel) {
    let best = null;
    let bestArea = 0;

    for (const link of panel.querySelectorAll("a[href]")) {
      if (!isPreviewLink(link)) continue;
      for (const img of link.querySelectorAll("img")) {
        if (img.naturalWidth === 0) continue;
        const r = img.getBoundingClientRect();
        if (r.width < 40 || r.height < 40) continue;
        if (img.checkVisibility?.({ checkVisibilityCSS: true }) === false) continue;
        const area = r.width * r.height;
        if (area > bestArea) { best = img; bestArea = area; }
      }
    }

    return best;
  }

  function findPreviewImage() {
    // Strategy 1: find the preview image inside a data-viewer-type panel
    for (const panel of document.querySelectorAll("[data-viewer-type]")) {
      const r = panel.getBoundingClientRect();
      if (r.width < 100 || r.height < 100) continue;
      if (r.right <= 0 || r.left >= window.innerWidth || r.bottom <= 0 || r.top >= window.innerHeight) continue;
      if (panel.checkVisibility?.({ checkVisibilityCSS: true }) === false) continue;

      const img = findPreviewImageInPanel(panel);
      if (img) return img;
    }

    // Strategy 2: structural fallback — largest right-side image
    const rightThreshold = window.innerWidth * 0.55;
    const vh = window.innerHeight;
    let best = null;
    let bestArea = 0;

    for (const img of document.querySelectorAll("img")) {
      if (img.naturalWidth === 0) continue;

      const r = img.getBoundingClientRect();
      if (r.width < 300 || r.height < 200) continue;
      if (r.left < rightThreshold) continue;
      if (r.bottom < 0 || r.top > vh) continue;
      if (img.checkVisibility?.({ checkVisibilityCSS: true }) === false) continue;

      const area = r.width * r.height;
      if (area > bestArea) { best = img; bestArea = area; }
    }

    return best;
  }

  // --- Find a suitable positioned ancestor to anchor the button ---

  function findImageContainer(img) {
    const imgRect = img.getBoundingClientRect();
    let el = img.parentElement;

    for (let i = 0; i < 5 && el; i++) {
      const r = el.getBoundingClientRect();
      if (Math.abs(r.width - imgRect.width) < 40 && Math.abs(r.height - imgRect.height) < 40) {
        return el;
      }
      const pos = getComputedStyle(el).position;
      if (pos === "relative" || pos === "absolute") {
        return el;
      }
      el = el.parentElement;
    }

    return img.parentElement;
  }

  // Resolve Instagram thumbnails using the link that wraps the preview.
  function findInstagramShortcode(img) {
    const link = img.closest("a[href]");
    if (!link) return null;

    try {
      const url = new URL(link.href);
      if (url.hostname !== "www.instagram.com" && url.hostname !== "instagram.com") return null;
      return url.pathname.match(/^\/(?:[^/]+\/)?(?:p|reels?|tv)\/([A-Za-z0-9_-]+)/)?.[1] ?? null;
    } catch {
      return null;
    }
  }

  // --- Button ---

  function createCopyButton() {
    const btn = document.createElement("button");
    btn.className = "occi-copy-btn";
    btn.innerHTML = COPY_ICON + "<span>Copy</span>";
    btn.title = "Copy image to clipboard";
    btn.addEventListener("click", handleCopyClick);
    return btn;
  }

  function showButtonState(btn, state) {
    btn.classList.remove("occi-loading", "occi-success", "occi-error");
    if (state === "loading") {
      void btn.offsetWidth;
      btn.classList.add("occi-loading");
    } else if (state) {
      btn.classList.add(state === "success" ? "occi-success" : "occi-error");
    }
    clearTimeout(btn._resetTimer);
    if (state && state !== "loading") {
      btn._resetTimer = setTimeout(() => showButtonState(btn, null), 2000);
    }
  }

  // --- Canvas-based copy (instant, no network) ---

  async function tryCanvasCopy(img) {
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext("2d").drawImage(img, 0, 0);
    const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
    if (!blob) throw new Error("toBlob failed");
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  }

  // --- Click handler ---

  let busy = false;

  async function handleCopyClick(e) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

    if (busy) return;

    const btn = e.currentTarget;
    const img = btn._targetImg;

    // currentSrc includes the browser's choice from picture/srcset.
    const src = img.currentSrc || img.src;
    if (!src || !btn.parentElement?.contains(img)) {
      showButtonState(btn, "error");
      return;
    }

    busy = true;
    const isProxy = isProxyUrl(src);
    const igShortcode = isProxy ? findInstagramShortcode(img) : null;

    if (e.altKey) {
      showButtonState(btn, "loading");
      try {
        const response = await chrome.runtime.sendMessage({ action: "downloadImage", src, igShortcode });
        showButtonState(btn, response?.success ? "success" : "error");
      } catch (err) {
        console.error("[One-Click Copy Image]", err);
        showButtonState(btn, "error");
      } finally {
        busy = false;
      }
      return;
    }

    showButtonState(btn, "loading");

    try {
      if (img.complete && img.naturalWidth > 0 && !looksLikeGif(src) && !isProxy) {
        try {
          await tryCanvasCopy(img);
          showButtonState(btn, "success");
          return;
        } catch {}
      }

      const response = await chrome.runtime.sendMessage({ action: "fetchImage", src, igShortcode });

      if (!response?.success) throw new Error(response?.error || "Fetch failed");

      if (response.isGif) {
        if (!response.copied && !response.downloaded) {
          throw new Error(response.error || "GIF copy/download failed");
        }
      } else {
        const raw = atob(response.pngBase64);
        const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        await navigator.clipboard.write([
          new ClipboardItem({ "image/png": new Blob([bytes], { type: "image/png" }) }),
        ]);
      }

      showButtonState(btn, "success");
    } catch (err) {
      console.error("[One-Click Copy Image]", err);
      showButtonState(btn, "error");
    } finally {
      busy = false;
    }
  }

  // --- Inject button on the preview image ---

  function attachButton(img) {
    const container = findImageContainer(img);
    if (!container) return null;

    const pos = getComputedStyle(container).position;
    if (pos === "static") container.style.position = "relative";

    const btn = createCopyButton();
    btn._targetImg = img;
    container.appendChild(btn);
    btn.classList.add("occi-visible");
    return btn;
  }

  let copyButton = null;

  function scanAndAttach() {
    const img = isGoogleImagesPage() ? findPreviewImage() : null;
    if (copyButton?.isConnected && copyButton._targetImg === img && copyButton.parentElement.contains(img)) return;

    copyButton?.remove();
    copyButton = img ? attachButton(img) : null;
  }

  // --- Throttled MutationObserver ---

  let scanTimer = null;
  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = requestAnimationFrame(() => {
      scanTimer = null;
      scanAndAttach();
    });
  }

  const root = document.body || document.documentElement;
  const observer = new MutationObserver(scheduleScan);
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributeFilter: ["hidden", "src", "srcset"],
  });
  root.addEventListener("load", (event) => {
    if (event.target instanceof HTMLImageElement) scheduleScan();
  }, true);
  scanAndAttach();
})();
