import type { PluginListenerHandle } from '@capacitor/core';

export interface InstalledInfo {
  packageName: string;
  versionCode: number;
  versionName: string;
  signingCertificateSha256: string | null;
}

export interface DownloadProgress {
  downloadedBytes: number;
  totalBytes: number;
}

export interface FaceHUBUpdaterPlugin {
  getInstalledInfo(): Promise<InstalledInfo>;
  canInstallPackages(): Promise<{ allowed: boolean }>;
  openInstallPermissionSettings(): Promise<void>;
  downloadVerifiedApk(options: {
    url: string;
    sha256: string;
    certificateSha256: string;
    sizeBytes: number;
    versionCode: number;
  }): Promise<{ verified: boolean; path: string; sizeBytes: number; sha256: string; versionCode: number }>;
  installVerifiedApk(options: { versionCode: number; sha256: string; certificateSha256: string }): Promise<{ installed: boolean }>;
  clearVerifiedApk(): Promise<void>;
  addListener(eventName: 'downloadProgress', listenerFunc: (progress: DownloadProgress) => void): Promise<PluginListenerHandle>;
}
