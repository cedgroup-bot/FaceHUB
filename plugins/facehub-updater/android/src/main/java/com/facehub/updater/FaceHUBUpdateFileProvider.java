package com.facehub.updater;

import androidx.core.content.FileProvider;

/**
 * Dedicated provider avoids conflicting with Capacitor's own FileProvider
 * while granting the Android package installer read access to verified APKs.
 */
public final class FaceHUBUpdateFileProvider extends FileProvider {
}
