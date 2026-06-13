# Ollama Live Translator Widget

A compact floating desktop translation widget for Windows and macOS. It uses a local Ollama model, so translations stay on your machine and latency is mostly limited by the model you choose.

## Requirements

- Node.js 20+
- Ollama running locally
- A small translation-capable model installed

Recommended fast models:

```powershell
ollama pull llama3.2:3b
ollama pull qwen2.5:3b
ollama pull gemma2:2b
```

## Run

Start Ollama first:

```powershell
ollama serve
```

Then run the widget:

```powershell
npm install
npm run dev
```

The widget calls:

```text
http://127.0.0.1:11434/api/generate
```

## Controls

- `Ctrl+Shift+T` on Windows/Linux or `Cmd+Shift+T` on macOS toggles the widget.
- Pin keeps the widget always on top.
- Model is editable, so you can type any local Ollama model name.
- Clipboard Auto watches copied text. Select text in another app, press `Ctrl+C`, and the widget translates it.
- Audio Listen uses local `whisper.cpp` from `tools/whisper.cpp` with the `ggml-base.en.bin` model. It listens to the default microphone. For system audio, route system sound to an input device such as Stereo Mix or a virtual audio cable.

## Build

```powershell
npm run build
npm run package
```

Build output is written to `release/`.
