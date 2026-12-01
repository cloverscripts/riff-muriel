package io.github.cloverscripts.muriel.auto;

import android.net.Uri;

/**
 * The ids of what Android Auto shows. A song's id says which list it was picked from and where, so the page plays
 * that list from there (with shuffle on, that song first and the rest of the list shuffled), the way a tap in the
 * app does. mobile/media-controls.js reads them (playMediaId); keep the two in step.
 *
 *   song/<list>/<index>/<song id>   a song of a list
 *   shuffle/<list>                  Shuffle play: a list in a random order
 *   pl:<playlist id>                a playlist (opens it, or plays it from the start)
 *
 * <list> is "fav", "recent", "queue", "search" or "pl:<playlist id>". Ids are URI-encoded, so they never hold a "/".
 */
final class MediaIds {
    static final String LIST_FAVORITES = "fav";
    static final String LIST_RECENT = "recent";
    static final String LIST_QUEUE = "queue";
    static final String LIST_SEARCH = "search";
    static final String PLAYLIST = "pl:";

    private MediaIds() {}

    static String playlistList(String playlistId) {
        return PLAYLIST + Uri.encode(playlistId);
    }

    static String song(String list, int index, String songId) {
        return "song/" + list + "/" + index + "/" + Uri.encode(songId);
    }

    static String shuffle(String list) {
        return "shuffle/" + list;
    }

    /** the playlist's id in a "pl:<id>" list, or null */
    static String playlistId(String list) {
        return list != null && list.startsWith(PLAYLIST) ? Uri.decode(list.substring(PLAYLIST.length())) : null;
    }
}
