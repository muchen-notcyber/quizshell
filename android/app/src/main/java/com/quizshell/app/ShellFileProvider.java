package com.quizshell.app;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.List;
import java.util.Locale;

/**
 * 纯平台轻量文件提供器（无 AndroidX 依赖）。
 * 1) 向系统相机开放应用私有 cache/camera 目录下的临时拍照文件 URI；
 * 2) 向系统包安装器只读开放应用私有 cache/updates 目录下的 APK 升级安装包 URI。
 */
public class ShellFileProvider extends ContentProvider {

    @Override
    public boolean onCreate() {
        return true;
    }

    private File resolveScopedFile(Uri uri, boolean readOnlyRequired) throws FileNotFoundException {
        if (getContext() == null || uri == null) {
            throw new FileNotFoundException("Invalid context or URI");
        }
        List<String> segs = uri.getPathSegments();
        if (segs == null || segs.isEmpty()) {
            throw new FileNotFoundException("Empty URI path");
        }

        String subDir = "camera";
        String name;
        if (segs.size() == 2 && "updates".equals(segs.get(0))) {
            subDir = "updates";
            name = segs.get(1);
            if (!readOnlyRequired) {
                throw new FileNotFoundException("Updates directory is read-only");
            }
            if (name == null || !name.toLowerCase(Locale.US).endsWith(".apk")) {
                throw new FileNotFoundException("Only .apk files are exposed under updates");
            }
        } else if (segs.size() == 1) {
            name = segs.get(0);
        } else {
            throw new FileNotFoundException("Unsupported provider scope");
        }

        if (name == null || name.isEmpty() || name.contains("/") || name.contains("\\") || name.contains("..")) {
            throw new FileNotFoundException("Invalid file name");
        }
        File baseDir = new File(getContext().getCacheDir(), subDir);
        if (!baseDir.exists() && !baseDir.mkdirs()) {
            throw new FileNotFoundException("Cannot create scoped directory");
        }
        File target = new File(baseDir, name);
        try {
            String dirCanon = baseDir.getCanonicalPath() + File.separator;
            String fileCanon = target.getCanonicalPath();
            if (!fileCanon.startsWith(dirCanon)) {
                throw new FileNotFoundException("Path traversal blocked");
            }
        } catch (IOException e) {
            throw new FileNotFoundException("Canonical path check failed");
        }
        return target;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        String m = (mode == null || mode.isEmpty()) ? "r" : mode.toLowerCase(Locale.US);
        boolean isReadOnly = "r".equals(m);
        File target = resolveScopedFile(uri, isReadOnly);
        int pfdMode = ParcelFileDescriptor.parseMode(m);
        if ("w".equals(m)) {
            pfdMode |= ParcelFileDescriptor.MODE_TRUNCATE;
        }
        return ParcelFileDescriptor.open(target, pfdMode);
    }

    @Override
    public String getType(Uri uri) {
        String name = uri != null ? uri.getLastPathSegment() : null;
        if (name != null) {
            String low = name.toLowerCase(Locale.US);
            if (low.endsWith(".apk")) return "application/vnd.android.package-archive";
            if (low.endsWith(".png")) return "image/png";
        }
        return "image/jpeg";
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        File target;
        try {
            target = resolveScopedFile(uri, true);
        } catch (FileNotFoundException e) {
            return null;
        }
        String[] cols = (projection != null && projection.length > 0)
            ? projection
            : new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE };
        MatrixCursor cursor = new MatrixCursor(cols, 1);
        Object[] row = new Object[cols.length];
        for (int i = 0; i < cols.length; i++) {
            if (OpenableColumns.DISPLAY_NAME.equals(cols[i])) {
                row[i] = target.getName();
            } else if (OpenableColumns.SIZE.equals(cols[i])) {
                row[i] = target.isFile() ? target.length() : 0L;
            }
        }
        cursor.addRow(row);
        return cursor;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException("Insert not supported");
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        try {
            File target = resolveScopedFile(uri, false);
            return target.exists() && target.delete() ? 1 : 0;
        } catch (FileNotFoundException e) {
            return 0;
        }
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("Update not supported");
    }
}
