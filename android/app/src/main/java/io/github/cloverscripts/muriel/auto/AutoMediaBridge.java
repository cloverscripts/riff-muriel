package io.github.cloverscripts.muriel.auto;

import android.content.Context;
import android.support.v4.media.MediaDescriptionCompat;
import android.support.v4.media.session.MediaSessionCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import io.github.cloverscripts.muriel.MediaControlsPlugin;

/**
 * What Android Auto can browse: the favorites, the playlists, the recently played songs and the queue, as the page
 * last sent them (AndroidAutoPlugin, from mobile/media-controls.js). The page lives in the app's WebView, but the
 * car can start Muriel's process without it (the phone in a pocket, the app closed), so the library is also kept in
 * a file and read back from there: the car's lists are never empty. Songs are only played by the page.
 */
public final class AutoMediaBridge {

    public static final class TrackItem {
        public final String id;
        public final String title;
        public final String artist;
        public final String album;
        public final String artUrl;
        public final long durationMs;

        TrackItem(JSONObject o) {
            id = o.optString("id", "");
            title = o.optString("title", "");
            artist = o.optString("artist", "");
            album = o.optString("album", "");
            artUrl = o.optString("artUrl", "");
            durationMs = Math.max(0L, o.optLong("durationMs", 0L));
        }
    }

    public static final class PlaylistItem {
        public final String id;
        public final String title;
        public final String artUrl;
        public final List<TrackItem> tracks;

        PlaylistItem(JSONObject o) {
            id = o.optString("id", "");
            title = o.optString("title", "");
            artUrl = o.optString("artUrl", "");
            tracks = tracks(o.optJSONArray("tracks"));
        }
    }

    public interface Listener {
        void onLibraryChanged();
    }

    /** Asks the page to search; its answer comes back through deliverSearchResults. */
    public interface SearchRequester {
        void request(String query);
    }

    private static final AutoMediaBridge INSTANCE = new AutoMediaBridge();
    private static final String FILE = "android-auto-library.json";
    // the songs after the current one that the car's queue button shows
    static final int QUEUE_WINDOW = 100;
    private static final long SEARCH_WAIT_MS = 8000;

    public static AutoMediaBridge get() {
        return INSTANCE;
    }

    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final Object lock = new Object();
    private volatile boolean loaded;
    private volatile Listener listener;
    private volatile SearchRequester searchRequester;

    private volatile List<TrackItem> favorites = Collections.emptyList();
    private volatile List<TrackItem> recent = Collections.emptyList();
    private volatile List<PlaylistItem> playlists = Collections.emptyList();
    // the queue from the current song on; queueStart is the current song's place in the page's queue
    private volatile List<TrackItem> queue = Collections.emptyList();
    private volatile int queueStart = 0;

    private volatile CountDownLatch searchLatch;
    private volatile List<TrackItem> searchResults = Collections.emptyList();

    private AutoMediaBridge() {}

    public void setListener(Listener l) { listener = l; }
    public void setSearchRequester(SearchRequester r) { searchRequester = r; }

    public List<TrackItem> favorites() { return favorites; }
    public List<TrackItem> recent() { return recent; }
    public List<PlaylistItem> playlists() { return playlists; }
    public List<TrackItem> queue() { return queue; }
    public int queueStart() { return queueStart; }
    public boolean isLoaded() { return loaded; }

    public PlaylistItem playlist(String id) {
        for (PlaylistItem p : playlists) if (p.id.equals(id)) return p;
        return null;
    }

    // ---- from the page ----

    /** The library, as JSON ({ favorites, recent, playlists }). Kept, and written to the file for next time. */
    public void updateLibrary(Context ctx, String json) {
        if (!apply(json)) return;
        Context app = ctx.getApplicationContext();
        io.execute(() -> write(app, json));
        Listener l = listener;
        if (l != null) l.onLibraryChanged();
    }

    /** The queue from the current song on (index: that song's place in the page's queue), for the car's queue button. */
    public void updateQueue(Context ctx, JSONArray tracks, int index, String title) {
        List<TrackItem> q = tracks(tracks);
        queue = q;
        queueStart = Math.max(0, index);
        MediaSessionCompat session = MediaControlsPlugin.session(ctx);
        List<MediaSessionCompat.QueueItem> items = new ArrayList<>();
        for (int i = 0; i < q.size() && i < QUEUE_WINDOW; i++) {
            TrackItem t = q.get(i);
            MediaDescriptionCompat.Builder d = new MediaDescriptionCompat.Builder()
                    .setMediaId(MediaIds.song(MediaIds.LIST_QUEUE, queueStart + i, t.id))
                    .setTitle(t.title)
                    .setSubtitle(t.artist);
            android.net.Uri art = ArtworkProvider.uriFor(ctx, t.artUrl);
            if (art != null) d.setIconUri(art);
            // the item's id is its place in the page's queue: skipping to it says where to go
            items.add(new MediaSessionCompat.QueueItem(d.build(), queueStart + i));
        }
        session.setQueue(items.isEmpty() ? null : items);
        session.setQueueTitle(title == null || title.isEmpty() ? null : title);
    }

    public void deliverSearchResults(JSONArray results) {
        searchResults = tracks(results);
        CountDownLatch l = searchLatch;
        if (l != null) l.countDown();
    }

    // ---- for the car ----

    /** Reads the file the first time the car asks while the page hasn't sent anything. Not on the main thread. */
    public void ensureLoaded(Context ctx) {
        if (loaded) return;
        synchronized (lock) {
            if (loaded) return;
            String json = read(ctx.getApplicationContext());
            if (json != null) apply(json);
            loaded = true;
        }
    }

    /**
     * Songs for a search typed or said in the car: the page searches the way the app does, online. Without the page,
     * or if it takes too long, the library is searched by title and artist. Not on the main thread.
     */
    public List<TrackItem> search(String query) {
        String q = query == null ? "" : query.trim();
        if (q.isEmpty()) return Collections.emptyList();
        SearchRequester r = searchRequester;
        if (r != null) {
            CountDownLatch latch = new CountDownLatch(1);
            searchLatch = latch;
            searchResults = Collections.emptyList();
            r.request(q);
            try {
                if (latch.await(SEARCH_WAIT_MS, TimeUnit.MILLISECONDS) && !searchResults.isEmpty()) return searchResults;
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } finally {
                if (searchLatch == latch) searchLatch = null;
            }
        }
        return searchLibrary(q);
    }

    /** The search results the car's songs point at ("search/<n>") */
    public List<TrackItem> lastSearchResults() { return searchResults; }

    private List<TrackItem> searchLibrary(String query) {
        String q = query.toLowerCase(Locale.ROOT);
        List<TrackItem> out = new ArrayList<>();
        List<String> seen = new ArrayList<>();
        List<List<TrackItem>> pools = new ArrayList<>();
        pools.add(favorites);
        pools.add(recent);
        for (PlaylistItem p : playlists) pools.add(p.tracks);
        for (List<TrackItem> pool : pools) {
            for (TrackItem t : pool) {
                if (seen.contains(t.id)) continue;
                if ((t.title + " " + t.artist).toLowerCase(Locale.ROOT).contains(q)) {
                    seen.add(t.id);
                    out.add(t);
                    if (out.size() >= 25) return out;
                }
            }
        }
        return out;
    }

    // ---- inside ----

    private boolean apply(String json) {
        try {
            JSONObject o = new JSONObject(json);
            List<PlaylistItem> pls = new ArrayList<>();
            JSONArray arr = o.optJSONArray("playlists");
            if (arr != null) for (int i = 0; i < arr.length(); i++) {
                JSONObject p = arr.optJSONObject(i);
                if (p != null) pls.add(new PlaylistItem(p));
            }
            favorites = tracks(o.optJSONArray("favorites"));
            recent = tracks(o.optJSONArray("recent"));
            playlists = Collections.unmodifiableList(pls);
            loaded = true;
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    static List<TrackItem> tracks(JSONArray arr) {
        if (arr == null) return Collections.emptyList();
        List<TrackItem> out = new ArrayList<>(arr.length());
        for (int i = 0; i < arr.length(); i++) {
            JSONObject t = arr.optJSONObject(i);
            if (t != null && !t.optString("id", "").isEmpty()) out.add(new TrackItem(t));
        }
        return Collections.unmodifiableList(out);
    }

    private static void write(Context ctx, String json) {
        File tmp = new File(ctx.getFilesDir(), FILE + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(json.getBytes(StandardCharsets.UTF_8));
        } catch (Exception e) {
            return;
        }
        // a whole file or the old one, never half of one
        File dest = new File(ctx.getFilesDir(), FILE);
        if (!tmp.renameTo(dest)) {
            dest.delete();
            tmp.renameTo(dest);
        }
    }

    private static String read(Context ctx) {
        File f = new File(ctx.getFilesDir(), FILE);
        if (!f.exists()) return null;
        try (InputStream in = new FileInputStream(f)) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return null;
        }
    }
}
