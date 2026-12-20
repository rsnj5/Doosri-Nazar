import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.matragate.app",
  appName: "Doosri Nazar",
  webDir: "dist",
  android: {
    // Photos of labels are read with the phone camera; nothing else needs native code.
    allowMixedContent: false,
    // Keep the app below the status bar on Android 15 phones.
    adjustMarginsForEdgeToEdge: "auto",
  },
};

export default config;
