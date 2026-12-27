(() => {
  "use strict";

  const COPY_ICON = `<svg viewBox="0 0 24 24"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/></svg>`;

  const DOWNLOAD_ICON = `<svg viewBox="0 0 24 24"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg>`;

  const PROXY_HOSTS = new Set(["encrypted-tbn0.gstatic.com", "encrypted-tbn1.gstatic.com", "encrypted-tbn2.gstatic.com", "encrypted-tbn3.gstatic.com"]);

  // Google shows a thumbnail first and swaps in the original once it loads.
  // A click before that waits until the preview has been open this long.
  const ORIGINAL_WAIT_MS = 3000;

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

  function findLargestVisibleImage(imgs) {
    let best = null;
    let bestArea = 0;

    for (const img of imgs) {
      if (img.naturalWidth === 0) continue;
      const r = img.getBoundingClientRect();
      if (r.width < 40 || r.height < 40) continue;
      if (img.checkVisibility?.({ checkVisibilityCSS: true }) === false) continue;
      const area = r.width * r.height;
      if (area > bestArea) { best = img; bestArea = area; }
    }

    return best;
  }

  function findPreviewImageInPanel(panel) {
    const links = [...panel.querySelectorAll("a[href]")].filter(isPreviewLink);
    return findLargestVisibleImage(links.flatMap((link) => [...link.querySelectorAll("img")]));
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
    setDownloadMode(btn, false);
    btn.addEventListener("click", handleCopyClick);
    return btn;
  }

  // Link shown next to the button, for the states that the installer can fix.
  const SETUP_LINKS = {
    missing: { text: "Enable GIF copy", title: "Set up the free helper that copies animated GIFs" },
    mismatch: { text: "Reconnect GIF helper", title: "The GIF helper is installed, but for a different copy of this extension" },
  };

  // Without the native helper, GIFs can only be saved to Downloads. The button
  // says so, and links to the setup page if that would fix it.
  function setDownloadMode(btn, on, helperStatus) {
    if (btn._downloadMode !== on) {
      btn._downloadMode = on;
      btn.classList.toggle("occi-download", on);
      btn.innerHTML = on ? DOWNLOAD_ICON + "<span>Download</span>" : COPY_ICON + "<span>Copy</span>";
      btn.title = on ? "Save GIF to your Downloads folder" : "Copy image to clipboard";
    }

    const link = on ? SETUP_LINKS[helperStatus] : undefined;
    if (btn._setupBtn && btn._setupBtn.textContent !== link?.text) {
      btn._setupBtn.remove();
      btn._setupBtn = null;
    }
    if (link && !btn._setupBtn) {
      const setup = document.createElement("button");
      setup.className = "occi-setup-btn";
      setup.textContent = link.text;
      setup.title = link.title;
      setup.addEventListener("click", (e) => handleSetupClick(e, helperStatus === "mismatch"));
      btn.after(setup);
      btn._setupBtn = setup;
    }
    if (btn.isConnected) placeButtons(btn);
  }

  // --- Placement ---
  // Some accounts get a layout where Google's Back / Previous / Next / More /
  // Close buttons float over the image. Fit in around whatever is there, found
  // by position rather than by class name.

  const BUTTON_INSET = 16;
  const BUTTON_GAP = 8;

  function placeButtons(btn) {
    const box = btn.parentElement.getBoundingClientRect();
    const panel = btn.closest("[data-viewer-type]");
    const dialog = btn.closest("[role=dialog]");
    // Google's buttons can stay put while the panel scrolls; don't chase them.
    if (panel && dialog && panel.getBoundingClientRect().top < dialog.getBoundingClientRect().top - 2) return;

    const row = [...(panel || btn.parentElement).querySelectorAll("button, [role=button]")]
      .filter((el) => el !== btn && el !== btn._setupBtn && el.checkVisibility?.({ checkVisibilityCSS: true }) !== false)
      .map((el) => el.getBoundingClientRect())
      .map((r) => ({ left: r.left - box.left, right: r.right - box.left, top: r.top - box.top, bottom: r.bottom - box.top }))
      .filter((r) => r.right > r.left && r.right > 0 && r.left < box.width && r.bottom > 0 && r.top < BUTTON_INSET + btn.offsetHeight)
      .sort((a, b) => a.left - b.left);

    let left = BUTTON_INSET;
    let top = BUTTON_INSET;
    if (row.length) {
      left = Math.min(Math.max(box.width - Math.max(...row.map((r) => r.right)), BUTTON_GAP), 2 * BUTTON_INSET);
      top = Math.max(Math.min(...row.map((r) => r.top)), BUTTON_GAP);
    }
    const nextRow = top + btn.offsetHeight + BUTTON_GAP;

    // First free spot in Google's row, or null if there is no room left.
    const fit = (start, width) => {
      for (const r of row) {
        if (start < r.right + BUTTON_GAP && start + width > r.left - BUTTON_GAP) start = r.right + BUTTON_GAP;
      }
      return start + width <= box.width - BUTTON_GAP ? start : null;
    };

    const btnLeft = fit(left, btn.offsetWidth);
    moveTo(btn, btnLeft ?? left, btnLeft === null ? nextRow : top);

    const setup = btn._setupBtn;
    if (!setup) return;
    const setupLeft = btnLeft === null ? null : fit(btnLeft + btn.offsetWidth + BUTTON_GAP, setup.offsetWidth);
    if (setupLeft !== null) moveTo(setup, setupLeft, top);
    else moveTo(setup, btnLeft ?? left, btnLeft === null ? nextRow + btn.offsetHeight + BUTTON_GAP : nextRow);
  }

  function moveTo(el, left, top) {
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  }

  function handleSetupClick(e, reconnect) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    chrome.runtime.sendMessage({ action: "openGifSetup", reconnect })
      .catch((err) => console.error("[One-Click Copy Image]", err));
  }

  // Asked once per page, and only when a GIF preview is opened.
  let gifHelper = null;

  async function askGifHelperStatus() {
    try {
      return (await chrome.runtime.sendMessage({ action: "gifHelperStatus" })).status;
    } catch {
      return "ready"; // Unknown: keep "Copy"; the click result corrects it.
    }
  }

  async function detectGif(btn) {
    if (btn._gifChecked) return;
    // Includes the original while Google still has it hidden behind the thumbnail.
    const imgs = [...btn.parentElement.querySelectorAll("img")];
    if (!imgs.some((img) => looksLikeGif(img.currentSrc || img.src))) return;

    btn._gifChecked = true;
    gifHelper ??= askGifHelperStatus();
    const status = await gifHelper;
    // A click may have finished meanwhile; its result is more reliable.
    if (status !== "ready" && !btn._clickDecided && btn.isConnected) {
      setDownloadMode(btn, true, status);
    }
  }

  // "success" (green) means the image is on the clipboard; "saved" (blue) means
  // it went to the Downloads folder.
  function showButtonState(btn, state) {
    btn.classList.remove("occi-loading", "occi-success", "occi-saved", "occi-error");
    if (state === "loading") {
      void btn.offsetWidth;
      btn.classList.add("occi-loading");
    } else if (state) {
      btn.classList.add(`occi-${state}`);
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

  // --- Pick the image to copy at click time ---

  function previewHref(img) {
    return img.closest("a[href]")?.href ?? null;
  }

  // Scans can lag behind Google's thumbnail → original swap, so look at what is
  // visible now, as long as it still belongs to this button's preview.
  function currentPreviewImage(btn) {
    const img = btn.isConnected ? findLargestVisibleImage(btn.parentElement.querySelectorAll("img")) : null;
    return img && previewHref(img) === btn._previewHref ? img : null;
  }

  // Falls back to the thumbnail if the original never shows up. Instagram posts
  // only ever get a thumbnail here; the background resolves those separately.
  async function resolvePreviewImage(btn) {
    const deadline = btn._attachedAt + ORIGINAL_WAIT_MS;
    let img = currentPreviewImage(btn);

    while (img && isProxyUrl(img.currentSrc || img.src) && !findInstagramShortcode(img) && performance.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const next = currentPreviewImage(btn);
      if (!next && !btn.isConnected) break;
      img = next || img;
    }

    return img;
  }

  // --- Click handler ---

  let busy = false;

  async function handleCopyClick(e) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

    if (busy) return;

    const btn = e.currentTarget;
    const { altKey } = e;

    busy = true;
    showButtonState(btn, "loading");

    try {
      const img = await resolvePreviewImage(btn);
      // currentSrc includes the browser's choice from picture/srcset.
      const src = img?.currentSrc || img?.src;
      if (!src) throw new Error("No preview image found");

      const isProxy = isProxyUrl(src);
      const igShortcode = isProxy ? findInstagramShortcode(img) : null;

      if (altKey) {
        const response = await chrome.runtime.sendMessage({ action: "downloadImage", src, igShortcode });
        showButtonState(btn, response?.success ? "saved" : "error");
        return;
      }

      if (img.complete && img.naturalWidth > 0 && !looksLikeGif(src) && !isProxy) {
        try {
          await tryCanvasCopy(img);
          showButtonState(btn, "success");
          return;
        } catch {}
      }

      const response = await chrome.runtime.sendMessage({ action: "fetchImage", src, igShortcode });

      if (!response?.success) throw new Error(response?.error || "Fetch failed");

      btn._clickDecided = true;

      if (response.isGif && !response.copied) {
        gifHelper = Promise.resolve(response.helper);
        setDownloadMode(btn, true, response.helper);
        if (!response.downloaded) throw new Error(response.error || "GIF copy/download failed");
        showButtonState(btn, "saved");
        return;
      }

      setDownloadMode(btn, false);

      if (response.isGif) {
        gifHelper = Promise.resolve("ready");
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
    btn._previewHref = previewHref(img);
    btn._attachedAt = performance.now();
    container.appendChild(btn);
    btn.classList.add("occi-visible");
    return btn;
  }

  let copyButton = null;

  function scanAndAttach() {
    const img = isGoogleImagesPage() ? findPreviewImage() : null;

    // Same preview: keep the button (and its progress state) through the
    // thumbnail → original swap.
    const samePreview = img && copyButton?.isConnected && copyButton.parentElement.contains(img) && copyButton._previewHref === previewHref(img);

    if (!samePreview) {
      copyButton?._setupBtn?.remove();
      copyButton?.remove();
      copyButton = img ? attachButton(img) : null;

      // Google shows and hides Back by changing a class on the panel.
      const dialog = copyButton?.closest("[role=dialog]");
      if (dialog) panelObserver.observe(dialog, { attributes: true, attributeFilter: ["class"] });
    }

    if (copyButton) {
      placeButtons(copyButton);
      detectGif(copyButton);
    }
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

  const panelObserver = new MutationObserver(scheduleScan);
  window.addEventListener("resize", scheduleScan);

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
