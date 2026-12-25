const REPO = "https://raw.githubusercontent.com/Gabe-LS/One-Click-Copy-Image/main/native-host";
const ID = chrome.runtime.id;

const SYSTEMS = {
  mac: {
    terminal: "Terminal",
    quit: " (Cmd+Q)",
    command: `bash <(curl -fsSL ${REPO}/macos/install.sh) ${ID}`,
  },
  win: {
    terminal: "PowerShell",
    quit: "",
    command: `irm ${REPO}/windows/install.ps1 -OutFile $env:TEMP\\occi-install.ps1; powershell -ExecutionPolicy Bypass -File $env:TEMP\\occi-install.ps1 -ExtensionId ${ID}; Remove-Item $env:TEMP\\occi-install.ps1`,
  },
};

const copyButton = document.getElementById("copy");

function show(os) {
  for (const key of ["terminal", "quit", "command"]) {
    document.getElementById(key).textContent = SYSTEMS[os][key];
  }
  for (const tab of document.querySelectorAll("[data-os]")) {
    tab.setAttribute("aria-pressed", String(tab.dataset.os === os));
  }
}

for (const tab of document.querySelectorAll("[data-os]")) {
  tab.addEventListener("click", () => show(tab.dataset.os));
}

copyButton.addEventListener("click", async () => {
  await navigator.clipboard.writeText(document.getElementById("command").textContent);
  copyButton.textContent = "Copied";
  setTimeout(() => { copyButton.textContent = "Copy command"; }, 2000);
});

show("mac");
chrome.runtime.getPlatformInfo().then(({ os }) => { if (os === "win") show("win"); });
