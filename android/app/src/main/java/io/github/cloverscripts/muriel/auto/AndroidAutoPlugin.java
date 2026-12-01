package io.github.cloverscripts.muriel.auto;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The page's side of Android Auto (mobile/media-controls.js): it sends the library and the queue for the car's
 * lists, and answers the car's searches. What the car's buttons and lists do comes to the page through the media
 * session, like the notification's buttons (MediaControlsPlugin, "action" events).
 */
@CapacitorPlugin(name = "MurielAndroidAuto")
public class AndroidAutoPlugin extends Plugin {

    @Override
    public void load() {
        AutoMediaBridge.get().setSearchRequester((query) -> {
            JSObject data = new JSObject();
            data.put("query", query);
            notifyListeners("search", data);
        });
    }

    /** { favorites, recent, playlists: [{ id, title, artUrl, tracks }] }; each song { id, title, artist, album, artUrl, durationMs } */
    @PluginMethod
    public void syncLibrary(PluginCall call) {
        AutoMediaBridge.get().updateLibrary(getContext(), call.getData().toString());
        call.resolve();
    }

    /** { tracks: the queue from the current song on, index: the current song's place in the queue, title } */
    @PluginMethod
    public void syncQueue(PluginCall call) {
        JSArray tracks = call.getArray("tracks");
        AutoMediaBridge.get().updateQueue(getContext(), tracks, call.getInt("index", 0), call.getString("title", ""));
        call.resolve();
    }

    /** { results: songs } for the search the "search" event asked for */
    @PluginMethod
    public void searchResults(PluginCall call) {
        AutoMediaBridge.get().deliverSearchResults(call.getArray("results"));
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        // the page is gone: searches look through the library instead of waiting for it
        AutoMediaBridge.get().setSearchRequester(null);
        super.handleOnDestroy();
    }
}
