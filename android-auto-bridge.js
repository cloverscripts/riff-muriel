(function () {
  const autoPlugin = window.Capacitor?.Plugins?.MurielAndroidAuto;
  if (!autoPlugin) return; // Su desktop (Electron) o browser non fa nulla

  function getAudioElement() {
    return document.querySelector('audio');
  }

  function mapTrack(t) {
    if (!t) return null;
    return {
      id: String(t.id || t.videoId || t.url || ''),
      title: String(t.title || t.name || 'Brano'),
      artist: String(t.artist || t.author || t.channel || ''),
      album: String(t.album || ''),
      artUrl: String(t.artwork || t.thumbnail || t.cover || ''),
      durationMs: Math.round((Number(t.duration) || 0) * 1000)
    };
  }

  // Da chiamare quando cambia brano, play/pausa o avanzamento
  window.syncMurielToAndroidAuto = function ({
    track,
    isPlaying,
    positionSec,
    durationSec,
    speed = 1,
    queueIndex = 0
  }) {
    const audio = getAudioElement();
    const mapped = mapTrack(track);
    if (mapped && durationSec) mapped.durationMs = Math.round(durationSec * 1000);

    autoPlugin.syncPlaybackState({
      track: mapped,
      isPlaying: Boolean(isPlaying ?? (audio && !audio.paused)),
      positionMs: Math.round((positionSec ?? audio?.currentTime ?? 0) * 1000),
      speed: Number(speed || audio?.playbackRate || 1),
      queueIndex
    });
  };

  // Da chiamare quando cambiano coda, preferiti, recenti o playlist
  window.syncMurielLibraryToAndroidAuto = function ({
    queue = [],
    favorites = [],
    recent = [],
    playlists = []
  }) {
    autoPlugin.syncLibrary({
      queue: queue.slice(0, 50).map(mapTrack).filter(Boolean),
      favorites: favorites.slice(0, 100).map(mapTrack).filter(Boolean),
      recent: recent.slice(0, 50).map(mapTrack).filter(Boolean),
      playlists: playlists.slice(0, 30).map(pl => ({
        id: String(pl.id || pl.name),
        title: String(pl.name || pl.title || 'Playlist'),
        artUrl: String(pl.cover || pl.artwork || ''),
        tracks: (pl.tracks || []).slice(0, 50).map(mapTrack).filter(Boolean)
      }))
    });
  };

  // Ascolta i comandi provenienti da Android Auto / comandi al volante
  autoPlugin.addListener('autoCommand', async (event) => {
    const { type, payload } = event || {};
    const audio = getAudioElement();

    switch (type) {
      case 'play':
        if (typeof window.murielPlay === 'function') window.murielPlay();
        else audio?.play();
        break;

      case 'pause':
        if (typeof window.murielPause === 'function') window.murielPause();
        else audio?.pause();
        break;

      case 'next':
        if (typeof window.murielNext === 'function') window.murielNext();
        break;

      case 'previous':
        if (typeof window.murielPrev === 'function') window.murielPrev();
        break;

      case 'seek':
        if (audio && payload?.positionMs != null) {
          audio.currentTime = payload.positionMs / 1000;
        }
        break;

      case 'duck':
        if (audio && payload?.volume != null) {
          audio.volume = payload.volume;
        }
        break;

      case 'toggleFavorite':
        if (typeof window.murielToggleFavorite === 'function') {
          window.murielToggleFavorite();
        }
        break;

      case 'playMediaId':
        if (typeof window.murielPlayById === 'function' && payload?.mediaId) {
          window.murielPlayById(payload.mediaId);
        }
        break;

      case 'skipToQueueIndex':
        if (typeof window.murielPlayQueueIndex === 'function' && payload?.queueIndex != null) {
          window.murielPlayQueueIndex(Number(payload.queueIndex));
        }
        break;

      case 'search': {
        let results = [];
        if (typeof window.murielSearch === 'function') {
          results = await window.murielSearch(payload?.query || '');
        }
        autoPlugin.syncSearchResults({
          results: (results || []).slice(0, 25).map(mapTrack).filter(Boolean)
        });
        break;
      }

      case 'playFromSearch': {
        if (typeof window.murielSearch === 'function') {
          const results = await window.murielSearch(payload?.query || '');
          if (results?.[0] && typeof window.murielPlayById === 'function') {
            window.murielPlayById(results[0].id);
          }
        }
        break;
      }
    }
  });

  // Avvisa la parte Java che il bridge JS è pronto
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => autoPlugin.markReady());
  } else {
    autoPlugin.markReady();
  }
})();