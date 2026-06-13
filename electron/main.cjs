const { app, BrowserWindow, ipcMain, globalShortcut, screen, clipboard } = require("electron");
const { spawn, execFile } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const isDev = !app.isPackaged;
let mainWindow;

/* ── tool paths ── */
const whisperDir = path.join(__dirname, "../tools/whisper.cpp");
const whisperCliPath = path.join(whisperDir, "Release/whisper-cli.exe");
const whisperModelPath = path.join(whisperDir, "ggml-base.en.bin");
const ffmpegPath = path.join(
  __dirname,
  "../tools/ffmpeg/ffmpeg-master-latest-win64-lgpl/bin/ffmpeg.exe"
);

/* ── loopback capture state ── */
let loopbackProcess = null;
let loopbackRunning = false;
const SEGMENT_SECONDS = 5;
const tempDir = path.join(os.tmpdir(), "ollama-live-translator");

function cleanWhisperOutput(text) {
  return text
    .replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^\[(Start speaking|BLANK_AUDIO)\]$/i.test(line))
    .filter((line) => !/^(init:|whisper_|SDL_main:|system_info:|ggml_|main:)/i.test(line))
    .join(" ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function sendStatus(text) {
  mainWindow?.webContents.send("audio:status", text);
}

function sendTranscript(text) {
  mainWindow?.webContents.send("audio:transcript", text);
}

function createWindow() {
  const primaryDisplay = screen.getPrimaryDisplay();
  const { width } = primaryDisplay.workAreaSize;

  mainWindow = new BrowserWindow({
    width: 920,
    height: 520,
    x: Math.max(width - 960, 24),
    y: 80,
    minWidth: 720,
    minHeight: 420,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: true,
    skipTaskbar: false,
    title: "Ollama Live Translator",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  mainWindow.setAlwaysOnTop(true, "floating");

  if (isDev) {
    mainWindow.loadURL("http://127.0.0.1:5173");
  } else {
    mainWindow.loadFile(path.join(__dirname, "../dist/index.html"));
  }
}

app.whenReady().then(() => {
  createWindow();

  globalShortcut.register("CommandOrControl+Shift+T", () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible()) {
      mainWindow.hide();
    } else {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  stopLoopback();
});

ipcMain.handle("window:minimize", () => mainWindow?.minimize());
ipcMain.handle("window:close", () => mainWindow?.close());
ipcMain.handle("window:toggleAlwaysOnTop", () => {
  if (!mainWindow) return false;
  const next = !mainWindow.isAlwaysOnTop();
  mainWindow.setAlwaysOnTop(next, "floating");
  return next;
});

ipcMain.handle("clipboard:readText", () => clipboard.readText());

/* ══════════════════════════════════════════════════════════════
   AUDIO DEVICE LISTING — uses ffmpeg dshow to enumerate
   all DirectShow audio capture devices on the system
   ══════════════════════════════════════════════════════════════ */

ipcMain.handle("audio:listDevices", async () => {
  return new Promise((resolve) => {
    const child = spawn(ffmpegPath, [
      "-list_devices", "true",
      "-f", "dshow",
      "-i", "dummy"
    ], { windowsHide: true });

    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });

    child.on("exit", () => {
      const devices = [];
      const lines = stderr.split("\n");
      let inAudio = false;

      for (const line of lines) {
        // Detect the "(audio)" section header
        if (/\]\s*DirectShow\s+audio\s+devices/i.test(line)) {
          inAudio = true;
          continue;
        }
        // Detect the "(video)" section header — stop
        if (/\]\s*DirectShow\s+video\s+devices/i.test(line)) {
          inAudio = false;
          continue;
        }

        if (inAudio) {
          // Match device name lines like:  [dshow @ ...] "Device Name" (audio)
          // or lines like:  [in#0 @ ...] "Device Name" (audio)
          const nameMatch = line.match(/\]\s*"([^"]+)"\s*\(audio\)/);
          if (nameMatch) {
            devices.push({
              id: nameMatch[1],   // dshow uses the device name as the ID
              name: nameMatch[1]
            });
          }
        }

        // Also catch format: [in#0 @ ...] "DeviceName" (audio)  without section header
        if (!inAudio) {
          const directMatch = line.match(/\]\s*"([^"]+)"\s*\(audio\)/);
          if (directMatch) {
            // Avoid duplicates
            if (!devices.some(d => d.id === directMatch[1])) {
              devices.push({
                id: directMatch[1],
                name: directMatch[1]
              });
            }
          }
        }
      }

      resolve(devices);
    });

    // Safety timeout
    setTimeout(() => {
      child.kill();
    }, 10000);
  });
});

/* ══════════════════════════════════════════════════════════════
   LOOPBACK AUDIO CAPTURE
   Captures audio from a dshow device using ffmpeg, saves
   5-second WAV segments, feeds each to whisper-cli for
   transcription, and sends results to the renderer.
   ══════════════════════════════════════════════════════════════ */

ipcMain.handle("audio:startLoopback", async (_event, { deviceName }) => {
  if (loopbackRunning) return { ok: true };
  if (!deviceName) return { ok: false, error: "No audio device selected" };

  fs.mkdirSync(tempDir, { recursive: true });
  loopbackRunning = true;
  sendStatus("Starting audio capture...");

  captureLoop(deviceName);
  return { ok: true };
});

ipcMain.handle("audio:stopLoopback", () => {
  stopLoopback();
  return { ok: true };
});

function stopLoopback() {
  loopbackRunning = false;
  if (loopbackProcess) {
    loopbackProcess.kill("SIGTERM");
    // Force kill after a short delay if it doesn't exit
    setTimeout(() => {
      try { loopbackProcess?.kill("SIGKILL"); } catch (_) { /* already dead */ }
    }, 2000);
    loopbackProcess = null;
  }
}

async function captureLoop(deviceName) {
  while (loopbackRunning) {
    const segmentId = crypto.randomUUID();
    const wavPath = path.join(tempDir, `${segmentId}.wav`);

    try {
      // Record one segment of audio using ffmpeg dshow
      await recordSegment(deviceName, wavPath);

      if (!loopbackRunning) break;

      // Check if the WAV file has enough data (at least ~32KB for usable audio)
      if (!fs.existsSync(wavPath) || fs.statSync(wavPath).size < 32000) {
        sendStatus("Listening... (silent)");
        continue;
      }

      // Transcribe the segment with whisper-cli
      sendStatus("Transcribing...");
      const text = await transcribeWav(wavPath);

      if (!loopbackRunning) break;

      if (text && isUsefulTranscript(text)) {
        sendTranscript(text);
        sendStatus("Transcript received");
      } else {
        sendStatus("Listening...");
      }
    } catch (err) {
      if (!loopbackRunning) break;
      const msg = err instanceof Error ? err.message : "Audio capture error";
      // Don't spam error status for transient issues
      if (!/timed out|killed/i.test(msg)) {
        sendStatus(`Error: ${msg}`);
      } else {
        sendStatus("Listening...");
      }
    } finally {
      // Clean up the temp WAV file
      fs.rmSync(wavPath, { force: true });
    }
  }

  sendStatus("Audio capture stopped");
}

function recordSegment(deviceName, outputPath) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, [
      "-y",
      "-hide_banner",
      "-loglevel", "error",
      "-f", "dshow",
      "-i", `audio=${deviceName}`,
      "-t", String(SEGMENT_SECONDS),
      "-ar", "16000",
      "-ac", "1",
      "-acodec", "pcm_s16le",
      outputPath
    ], {
      windowsHide: true,
      cwd: path.dirname(ffmpegPath)
    });

    loopbackProcess = child;

    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });

    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error("Recording timed out"));
    }, (SEGMENT_SECONDS + 10) * 1000);

    child.on("error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });

    child.on("exit", (code) => {
      clearTimeout(timeout);
      loopbackProcess = null;
      if (code === 0 || code === null) {
        resolve();
      } else {
        reject(new Error(stderr.trim() || `ffmpeg exited with code ${code}`));
      }
    });
  });
}

function transcribeWav(wavPath) {
  return new Promise((resolve, reject) => {
    const outputBasePath = wavPath.replace(/\.wav$/, "");
    const outputTextPath = `${outputBasePath}.txt`;

    const child = spawn(whisperCliPath, [
      "--model", whisperModelPath,
      "--language", "en",
      "--no-timestamps",
      "--no-prints",
      "--no-gpu",
      "--no-flash-attn",
      "--threads", "2",
      "--beam-size", "1",
      "--output-txt",
      "--output-file", outputBasePath,
      "--file", wavPath
    ], {
      windowsHide: true,
      cwd: path.dirname(whisperCliPath)
    });

    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error("Whisper timed out"));
    }, 60_000);

    child.on("error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });

    child.on("exit", (code) => {
      clearTimeout(timeout);
      try {
        if (fs.existsSync(outputTextPath)) {
          const text = cleanWhisperOutput(fs.readFileSync(outputTextPath, "utf8"));
          fs.rmSync(outputTextPath, { force: true });
          resolve(text);
        } else {
          resolve("");
        }
      } catch (err) {
        reject(err);
      }
    });
  });
}

function isUsefulTranscript(text) {
  const words = text.match(/[A-Za-z]{2,}/g) ?? [];
  return words.length >= 2 || text.length >= 18;
}

/* ══════════════════════════════════════════════════════════════
   SINGLE-CHUNK TRANSCRIPTION (kept for clipboard/manual use)
   ══════════════════════════════════════════════════════════════ */

function runProcess(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const timeoutMs = options.timeoutMs;
    const spawnOptions = { ...options };
    delete spawnOptions.timeoutMs;
    const child = spawn(command, args, {
      windowsHide: true,
      cwd: path.dirname(command),
      ...spawnOptions
    });
    let stdout = "";
    let stderr = "";
    let timeout;

    if (timeoutMs) {
      timeout = setTimeout(() => {
        child.kill();
        reject(new Error(`${path.basename(command)} timed out`));
      }, timeoutMs);
    }

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      if (timeout) clearTimeout(timeout);
      reject(error);
    });
    child.on("exit", (code) => {
      if (timeout) clearTimeout(timeout);
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(stderr || `${path.basename(command)} exited with ${code}`));
      }
    });
  });
}

ipcMain.handle("audio:transcribeChunk", async (_event, payload) => {
  const id = crypto.randomUUID();
  fs.mkdirSync(tempDir, { recursive: true });

  const inputPath = path.join(tempDir, `${id}.webm`);
  const wavPath = path.join(tempDir, `${id}.wav`);
  const outputBasePath = path.join(tempDir, id);
  const outputTextPath = `${outputBasePath}.txt`;

  try {
    const inputBuffer = Buffer.from(payload.base64, "base64");
    if (inputBuffer.length < 1500) {
      return { ok: false, text: "", error: "Audio chunk is empty" };
    }

    fs.writeFileSync(inputPath, inputBuffer);
    await runProcess(ffmpegPath, [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      inputPath,
      "-ar",
      "16000",
      "-ac",
      "1",
      wavPath
    ], { timeoutMs: 30_000 });

    if (!fs.existsSync(wavPath) || fs.statSync(wavPath).size < 32000) {
      return { ok: false, text: "", error: "No usable audio in chunk" };
    }

    await runProcess(whisperCliPath, [
      "--model",
      whisperModelPath,
      "--language",
      "en",
      "--no-timestamps",
      "--no-prints",
      "--no-gpu",
      "--no-flash-attn",
      "--threads",
      "2",
      "--beam-size",
      "1",
      "--output-txt",
      "--output-file",
      outputBasePath,
      "--file",
      wavPath
    ], { timeoutMs: 60_000 });

    const text = fs.existsSync(outputTextPath)
      ? cleanWhisperOutput(fs.readFileSync(outputTextPath, "utf8"))
      : "";
    return { ok: true, text };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Audio transcription failed";
    return {
      ok: false,
      text: "",
      error: /whisper-cli\.exe exited/i.test(message)
        ? "Whisper skipped a bad audio chunk"
        : message
    };
  } finally {
    fs.rmSync(inputPath, { force: true });
    fs.rmSync(wavPath, { force: true });
    fs.rmSync(outputTextPath, { force: true });
  }
});
