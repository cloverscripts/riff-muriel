package io.github.cloverscripts.muriel.auto;

import android.content.ContentResolver;
import android.net.Uri;
import android.os.Bundle;
import android.os.Process;
import android.support.v4.media.MediaBrowserCompat;
import android.support.v4.media.MediaDescriptionCompat;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.media.MediaBrowserServiceCompat;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import io.github.cloverscripts.muriel.MediaControlsPlugin;
import io.github.cloverscripts.muriel.R;

/**
 * Muriel in Android Auto: the lists the car shows (Favorites, Playlists, Recent, Queue, each with Shuffle play where
 * it fits) and its search. The car plays through the same media session as the notification and the lock screen
 * (MediaControlsPlugin.session), so its buttons and the songs picked here go to the page, which plays them.
 * The lists come from AutoMediaBridge.
 */
public class MurielAutoMediaService extends MediaBrowserServiceCompat implements AutoMediaBridge.Listener {
    public static volatile boolean running;

    private static final String ROOT = "root";
    // for apps that aren't the car or the phone itself: they may use the session's buttons, not see the library
    private static final String EMPTY_ROOT = "empty";
    private static final String TAB_FAVORITES = "tab:fav";
    private static final String TAB_PLAYLISTS = "tab:playlists";
    private static final String TAB_RECENT = "tab:recent";
    private static final String TAB_QUEUE = "tab:queue";
    // a long list is split into folders of this many songs ("<list id>#<page>")
    private static final int PAGE_SIZE = 200;

    private static final String CONTENT_STYLE_SUPPORTED = "android.media.browse.CONTENT_STYLE_SUPPORTED";
    private static final String CONTENT_STYLE_BROWSABLE = "android.media.browse.CONTENT_STYLE_BROWSABLE_HINT";
    private static final String CONTENT_STYLE_PLAYABLE = "android.media.browse.CONTENT_STYLE_PLAYABLE_HINT";
    private static final String SEARCH_SUPPORTED = "android.media.browse.SEARCH_SUPPORTED";
    private static final int STYLE_LIST = 1;
    private static final int STYLE_GRID = 2;

    // who may browse: the phone's own system, Android Auto and Google's car and voice apps (checked against the uid)
    private static final Set<String> TRUSTED = new HashSet<>(Arrays.asList(
            "com.google.android.projection.gearhead",   // Android Auto
            "com.google.android.autosimulator",         // the Desktop Head Unit, for testing
            "com.google.android.carassistant",
            "com.google.android.googlequicksearchbox",  // Google Assistant / Gemini
            "com.google.android.wearable.app",
            "com.android.car.media",
            "com.android.bluetooth",                    // a car's own screen over Bluetooth
            "com.android.systemui"));

    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        setSessionToken(MediaControlsPlugin.session(this).getSessionToken());
        AutoMediaBridge.get().setListener(this);
    }

    @Override
    public void onDestroy() {
        running = false;
        AutoMediaBridge.get().setListener(null);
        worker.shutdownNow();
        MediaControlsPlugin.releaseSessionIfUnused();
        super.onDestroy();
    }

    @Nullable
    @Override
    public BrowserRoot onGetRoot(@NonNull String clientPackageName, int clientUid, @Nullable Bundle rootHints) {
        // asked for the last song to resume from (the system's media player after a restart): Muriel can't play
        // without its page, so it doesn't offer one
        if (rootHints != null && rootHints.getBoolean(BrowserRoot.EXTRA_RECENT)) return null;
        if (!trusted(clientPackageName, clientUid)) return new BrowserRoot(EMPTY_ROOT, null);
        Bundle extras = new Bundle();
        extras.putBoolean(CONTENT_STYLE_SUPPORTED, true);
        extras.putInt(CONTENT_STYLE_BROWSABLE, STYLE_GRID);
        extras.putInt(CONTENT_STYLE_PLAYABLE, STYLE_LIST);
        extras.putBoolean(SEARCH_SUPPORTED, true);
        return new BrowserRoot(ROOT, extras);
    }

    private boolean trusted(String pkg, int uid) {
        if (uid == Process.myUid() || uid == Process.SYSTEM_UID) return true;
        if (!TRUSTED.contains(pkg)) return false;
        String[] owned = getPackageManager().getPackagesForUid(uid);
        return owned != null && Arrays.asList(owned).contains(pkg);
    }

    @Override
    public void onLoadChildren(@NonNull String parentId, @NonNull Result<List<MediaBrowserCompat.MediaItem>> result) {
        AutoMediaBridge bridge = AutoMediaBridge.get();
        if (bridge.isLoaded()) {
            result.sendResult(children(parentId));
            return;
        }
        // the first time without the page: the library is read from its file, off the main thread
        result.detach();
        worker.execute(() -> {
            bridge.ensureLoaded(this);
            result.sendResult(children(parentId));
        });
    }

    @Override
    public void onSearch(@NonNull String query, Bundle extras, @NonNull Result<List<MediaBrowserCompat.MediaItem>> result) {
        result.detach();
        worker.execute(() -> {
            AutoMediaBridge bridge = AutoMediaBridge.get();
            bridge.ensureLoaded(this);
            List<AutoMediaBridge.TrackItem> found = bridge.search(query);
            // the page's results are picked by their place in its list; songs from the library by their id
            boolean fromPage = found == bridge.lastSearchResults();
            List<MediaBrowserCompat.MediaItem> items = new ArrayList<>();
            for (int i = 0; i < found.size(); i++) {
                AutoMediaBridge.TrackItem t = found.get(i);
                items.add(song(fromPage ? MediaIds.LIST_SEARCH : "lib", i, t));
            }
            result.sendResult(items);
        });
    }

    @Override
    public void onLibraryChanged() {
        notifyChildrenChanged(TAB_FAVORITES);
        notifyChildrenChanged(TAB_PLAYLISTS);
        notifyChildrenChanged(TAB_RECENT);
        notifyChildrenChanged(TAB_QUEUE);
    }

    private List<MediaBrowserCompat.MediaItem> children(String parentId) {
        AutoMediaBridge bridge = AutoMediaBridge.get();
        List<MediaBrowserCompat.MediaItem> items = new ArrayList<>();
        if (EMPTY_ROOT.equals(parentId)) return items;
        if (ROOT.equals(parentId)) {
            // the tabs along the top of the car's screen (at most four)
            items.add(tab(TAB_FAVORITES, R.string.auto_favorites, R.drawable.ic_auto_fav, STYLE_LIST));
            items.add(tab(TAB_PLAYLISTS, R.string.auto_playlists, R.drawable.ic_auto_playlist, STYLE_LIST));
            items.add(tab(TAB_RECENT, R.string.auto_recent, R.drawable.ic_auto_recent, STYLE_LIST));
            items.add(tab(TAB_QUEUE, R.string.auto_queue, R.drawable.ic_auto_queue, STYLE_LIST));
            return items;
        }
        if (TAB_PLAYLISTS.equals(parentId)) {
            for (AutoMediaBridge.PlaylistItem p : bridge.playlists()) items.add(playlist(p));
            return items;
        }
        if (TAB_QUEUE.equals(parentId)) {
            // from the song playing on, in the order they play (shuffled when shuffle is on)
            List<AutoMediaBridge.TrackItem> q = bridge.queue();
            for (int i = 0; i < q.size(); i++) items.add(song(MediaIds.LIST_QUEUE, bridge.queueStart() + i, q.get(i)));
            return items;
        }

        String id = parentId;
        int page = -1;
        int hash = parentId.lastIndexOf('#');
        if (hash > 0) {
            id = parentId.substring(0, hash);
            try { page = Integer.parseInt(parentId.substring(hash + 1)); } catch (NumberFormatException e) { page = 0; }
        }
        String list;
        List<AutoMediaBridge.TrackItem> tracks;
        if (TAB_FAVORITES.equals(id)) {
            list = MediaIds.LIST_FAVORITES;
            tracks = bridge.favorites();
        } else if (TAB_RECENT.equals(id)) {
            list = MediaIds.LIST_RECENT;
            tracks = bridge.recent();
        } else if (MediaIds.playlistId(id) != null) {
            AutoMediaBridge.PlaylistItem p = bridge.playlist(MediaIds.playlistId(id));
            if (p == null) return items;
            list = id;
            tracks = p.tracks;
        } else {
            return items;
        }

        if (page < 0 && tracks.size() > PAGE_SIZE) {
            // Shuffle play, then the songs in folders of PAGE_SIZE
            if (!MediaIds.LIST_RECENT.equals(list)) items.add(shufflePlay(list));
            for (int from = 0, p = 0; from < tracks.size(); from += PAGE_SIZE, p++) {
                int to = Math.min(tracks.size(), from + PAGE_SIZE);
                items.add(folder(id + "#" + p, getString(R.string.auto_songs_range, from + 1, to)));
            }
            return items;
        }
        int from = page < 0 ? 0 : page * PAGE_SIZE;
        int to = page < 0 ? tracks.size() : Math.min(tracks.size(), from + PAGE_SIZE);
        if (page < 0 && tracks.size() > 1 && !MediaIds.LIST_RECENT.equals(list)) items.add(shufflePlay(list));
        for (int i = from; i < to; i++) items.add(song(list, i, tracks.get(i)));
        return items;
    }

    private Uri resourceUri(int res) {
        return new Uri.Builder().scheme(ContentResolver.SCHEME_ANDROID_RESOURCE)
                .authority(getResources().getResourcePackageName(res))
                .appendPath(getResources().getResourceTypeName(res))
                .appendPath(getResources().getResourceEntryName(res))
                .build();
    }

    private MediaBrowserCompat.MediaItem tab(String id, int title, int icon, int playableStyle) {
        Bundle extras = new Bundle();
        extras.putInt(CONTENT_STYLE_BROWSABLE, STYLE_GRID);
        extras.putInt(CONTENT_STYLE_PLAYABLE, playableStyle);
        MediaDescriptionCompat d = new MediaDescriptionCompat.Builder()
                .setMediaId(id)
                .setTitle(getString(title))
                .setIconUri(resourceUri(icon))
                .setExtras(extras)
                .build();
        return new MediaBrowserCompat.MediaItem(d, MediaBrowserCompat.MediaItem.FLAG_BROWSABLE);
    }

    private MediaBrowserCompat.MediaItem folder(String id, String title) {
        Bundle extras = new Bundle();
        extras.putInt(CONTENT_STYLE_PLAYABLE, STYLE_LIST);
        MediaDescriptionCompat d = new MediaDescriptionCompat.Builder().setMediaId(id).setTitle(title).setExtras(extras).build();
        return new MediaBrowserCompat.MediaItem(d, MediaBrowserCompat.MediaItem.FLAG_BROWSABLE);
    }

    // a playlist: opens to its songs, or plays from the car's play button on it
    private MediaBrowserCompat.MediaItem playlist(AutoMediaBridge.PlaylistItem p) {
        Bundle extras = new Bundle();
        extras.putInt(CONTENT_STYLE_PLAYABLE, STYLE_LIST);
        int n = p.tracks.size();
        MediaDescriptionCompat.Builder d = new MediaDescriptionCompat.Builder()
                .setMediaId(MediaIds.playlistList(p.id))
                .setTitle(p.title)
                .setSubtitle(getResources().getQuantityString(R.plurals.auto_song_count, n, n))
                .setExtras(extras);
        Uri art = ArtworkProvider.uriFor(this, p.artUrl);
        d.setIconUri(art != null ? art : resourceUri(R.drawable.ic_auto_playlist));
        return new MediaBrowserCompat.MediaItem(d.build(),
                MediaBrowserCompat.MediaItem.FLAG_BROWSABLE | MediaBrowserCompat.MediaItem.FLAG_PLAYABLE);
    }

    private MediaBrowserCompat.MediaItem shufflePlay(String list) {
        MediaDescriptionCompat d = new MediaDescriptionCompat.Builder()
                .setMediaId(MediaIds.shuffle(list))
                .setTitle(getString(R.string.auto_shuffle_play))
                .setIconUri(resourceUri(R.drawable.ic_auto_shuffle))
                .build();
        return new MediaBrowserCompat.MediaItem(d, MediaBrowserCompat.MediaItem.FLAG_PLAYABLE);
    }

    private MediaBrowserCompat.MediaItem song(String list, int index, AutoMediaBridge.TrackItem t) {
        MediaDescriptionCompat.Builder d = new MediaDescriptionCompat.Builder()
                .setMediaId(MediaIds.song(list, index, t.id))
                .setTitle(t.title)
                .setSubtitle(t.artist);
        if (!t.album.isEmpty()) d.setDescription(t.album);
        Uri art = ArtworkProvider.uriFor(this, t.artUrl);
        if (art != null) d.setIconUri(art);
        return new MediaBrowserCompat.MediaItem(d.build(), MediaBrowserCompat.MediaItem.FLAG_PLAYABLE);
    }
}
