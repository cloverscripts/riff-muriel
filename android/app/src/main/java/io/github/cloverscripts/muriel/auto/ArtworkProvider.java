package io.github.cloverscripts.muriel.auto;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Covers for Android Auto. The car only loads pictures from content:// (or android.resource://) addresses, never
 * from the web, so a cover's https address is handed to it as content://<app>.artwork/art?u=<address>, and this
 * downloads it (once: kept in the cache) when the car opens it. Only addresses Muriel itself handed out are
 * fetched, so other apps can't use this to download whatever they like.
 */
public class ArtworkProvider extends ContentProvider {
    private static final Set<String> handedOut = ConcurrentHashMap.newKeySet();
    private static final int MAX_BYTES = 6 * 1024 * 1024;
    private static final int MAX_FILES = 400;

    /** The address the car loads a cover from; null for anything that isn't an https picture. */
    public static Uri uriFor(Context ctx, String url) {
        if (url == null || !url.startsWith("https://")) return null;
        if (handedOut.size() > 20000) handedOut.clear();
        handedOut.add(url);
        return new Uri.Builder().scheme("content").authority(ctx.getPackageName() + ".artwork")
                .appendPath("art").appendQueryParameter("u", url).build();
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        String url = uri.getQueryParameter("u");
        Context ctx = getContext();
        if (ctx == null || url == null || !url.startsWith("https://") || !handedOut.contains(url)) throw new FileNotFoundException();
        File dir = new File(ctx.getCacheDir(), "auto-art");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new FileNotFoundException();
        File file = new File(dir, hash(url));
        if (!file.isFile() || file.length() == 0) {
            download(url, dir, file);
            prune(dir);
        }
        file.setLastModified(System.currentTimeMillis());
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    private static void download(String url, File dir, File dest) throws FileNotFoundException {
        File tmp = new File(dir, dest.getName() + ".part");
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(8000);
            if (conn.getResponseCode() / 100 != 2) throw new FileNotFoundException();
            int total = 0;
            try (InputStream in = conn.getInputStream(); OutputStream out = new FileOutputStream(tmp)) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) > 0) {
                    total += n;
                    if (total > MAX_BYTES) throw new FileNotFoundException();
                    out.write(buf, 0, n);
                }
            }
            if (total == 0 || !tmp.renameTo(dest)) throw new FileNotFoundException();
        } catch (FileNotFoundException e) {
            tmp.delete();
            throw e;
        } catch (Exception e) {
            tmp.delete();
            throw new FileNotFoundException(String.valueOf(e.getMessage()));
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    // the oldest covers go once there are many
    private static void prune(File dir) {
        File[] files = dir.listFiles();
        if (files == null || files.length <= MAX_FILES) return;
        Arrays.sort(files, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
        for (int i = 0; i < files.length - MAX_FILES; i++) files[i].delete();
    }

    private static String hash(String s) {
        try {
            byte[] d = MessageDigest.getInstance("SHA-1").digest(s.getBytes("UTF-8"));
            StringBuilder b = new StringBuilder();
            for (byte x : d) b.append(String.format("%02x", x));
            return b.toString();
        } catch (Exception e) {
            return Integer.toHexString(s.hashCode());
        }
    }

    @Override
    public String getType(Uri uri) {
        return "image/*";
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        return null;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        return 0;
    }
}
