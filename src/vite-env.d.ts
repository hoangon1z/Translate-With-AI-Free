/// <reference types="vite/client" />

interface AudioDevice {
  id: string;
  name: string;
}

interface Window {
  widgetWindow?: {
    minimize: () => Promise<void>;
    close: () => Promise<void>;
    toggleAlwaysOnTop: () => Promise<boolean>;
  };
  clipboardText?: {
    read: () => Promise<string>;
  };
  audioCapture?: {
    listDevices: () => Promise<AudioDevice[]>;
    startLoopback: (deviceName: string) => Promise<{ ok: boolean; error?: string }>;
    stopLoopback: () => Promise<{ ok: boolean }>;
    transcribeChunk: (payload: { base64: string }) => Promise<{ ok: boolean; text: string; error?: string }>;
    onTranscript: (callback: (text: string) => void) => () => void;
    onStatus: (callback: (status: string) => void) => () => void;
  };
}
