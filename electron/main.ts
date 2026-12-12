import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { ChildProcess, spawn } from "child_process";
import fs from "fs";
import path from "path";

let mainWindow: BrowserWindow | null = null;
let engineProcess: ChildProcess | null = null;

const ENGINE_PORT = process.env.ENGINE_PORT || "18421";
const ENGINE_URL = `http://127.0.0.1:${ENGINE_PORT}`;
const isDev = !app.isPackaged;

function findBundledEngineBinary(): string | null {
  const resDir = isDev ? path.resolve(__dirname, "..") : process.resourcesPath;
  const exeName = process.platform === "win32" ? "docclone-engine.exe" : "docclone-engine";
  const candidates = [
    path.join(resDir, "engine", exeName),
    path.join(resDir, "dist-engine", "docclone-engine", exeName),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function findPythonExecutable(): string {
  const rootDir = isDev ? path.resolve(__dirname, "..") : process.resourcesPath;
  const venvWin = path.join(rootDir, "engine", ".venv", "Scripts", "python.exe");
  const venvUnix = path.join(rootDir, "engine", ".venv", "bin", "python");

  if (fs.existsSync(venvWin)) return venvWin;
  if (fs.existsSync(venvUnix)) return venvUnix;
  return process.platform === "win32" ? "python" : "python3";
}

function buildEngineEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ENGINE_PORT, PYTHONUTF8: "1" };
  const resDir = isDev ? path.resolve(__dirname, "..", "resources") : process.resourcesPath;
  const tessBin = path.join(
    resDir,
    "tesseract",
    process.platform === "win32" ? "tesseract.exe" : "tesseract"
  );
  const tessData = path.join(resDir, "tesseract", "tessdata");
  if (fs.existsSync(tessBin)) {
    env.TESSERACT_CMD = tessBin;
  }
  if (fs.existsSync(tessData)) {
    env.TESSDATA_PREFIX = tessData;
  }
  return env;
}

function startPythonEngineIfNeeded(): void {
  fetch(`${ENGINE_URL}/api/health`)
    .then((res) => {
      if (res.ok) return;
      spawnEngine();
    })
    .catch(() => {
      spawnEngine();
    });
}

function spawnEngine(): void {
  if (engineProcess) return;
  const env = buildEngineEnv();

  // 1. Prefer compiled standalone engine binary in packaged .exe builds
  const bundledBin = findBundledEngineBinary();
  if (bundledBin) {
    engineProcess = spawn(bundledBin, [], {
      cwd: path.dirname(bundledBin),
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  } else {
    // 2. Fallback to Python script in dev / local Python venv
    const rootDir = isDev ? path.resolve(__dirname, "..") : process.resourcesPath;
    const serverScript = path.join(rootDir, "engine", "server.py");
    if (!fs.existsSync(serverScript)) return;

    const pythonBin = findPythonExecutable();
    engineProcess = spawn(pythonBin, [serverScript], {
      cwd: rootDir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  }

  engineProcess.stdout?.on("data", (d) => console.log(`[Engine] ${d.toString().trim()}`));
  engineProcess.stderr?.on("data", (d) => console.error(`[Engine] ${d.toString().trim()}`));
  engineProcess.on("exit", () => {
    engineProcess = null;
  });
}

function resolveWindowIcon(): string | undefined {
  const rootDir = isDev ? path.resolve(__dirname, "..") : process.resourcesPath;
  const candidates = [
    path.join(rootDir, "build", "icon.png"),
    path.join(rootDir, "build", "icon.ico"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    title: "DocClone Studio — Ảnh sang Word & Excel Chuẩn 99-100% Offline",
    icon: resolveWindowIcon(),
    backgroundColor: "#F2F1EC",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);

  if (isDev) {
    mainWindow.loadURL("http://localhost:5173");
  } else {
    mainWindow.loadFile(path.join(__dirname, "../dist/index.html"));
  }

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

ipcMain.handle(
  "desktop:save-file",
  async (
    _event,
    args: { defaultName: string; bytes: Uint8Array; filters: { name: string; extensions: string[] }[] }
  ) => {
    if (!mainWindow) return { canceled: true };
    const result = await dialog.showSaveDialog(mainWindow, {
      title: "Lưu tài liệu",
      defaultPath: args.defaultName,
      filters: args.filters,
    });
    if (result.canceled || !result.filePath) {
      return { canceled: true };
    }
    fs.writeFileSync(result.filePath, Buffer.from(args.bytes));
    return { canceled: false, filePath: result.filePath };
  }
);

ipcMain.handle("desktop:open-path", async (_event, filePath: string) => {
  if (!filePath) return;
  await shell.openPath(filePath);
});

ipcMain.handle("desktop:reveal-file", async (_event, filePath: string) => {
  if (!filePath) return;
  shell.showItemInFolder(filePath);
});

ipcMain.handle("desktop:get-engine-url", async () => ENGINE_URL);

app.whenReady().then(() => {
  startPythonEngineIfNeeded();
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (engineProcess) {
    engineProcess.kill();
    engineProcess = null;
  }
  if (process.platform !== "darwin") {
    app.quit();
  }
});
