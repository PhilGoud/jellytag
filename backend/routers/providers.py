from fastapi import APIRouter, Depends
from .. import audio_core
from .. import state as app_state
from ..services.provider_matcher import suggest_track_numbers

router = APIRouter(prefix="/api/providers", tags=["providers"])


@router.get("/search")
def search_metadata_providers(
    artist: str = "",
    album: str = "",
    title: str = "",
    local_duration: float = 0.0,
    user: str = Depends(app_state.verify_token),
):
    return audio_core.search_providers(
        artist=artist,
        album=album,
        title=title,
        local_duration=local_duration,
    )


@router.get("/album-search")
def search_album_metadata_providers(
    artist: str = "",
    album: str = "",
    album_artist: str = "",
    user: str = Depends(app_state.verify_token),
):
    return audio_core.search_album_providers(artist=artist, album=album, album_artist=album_artist)


@router.get("/album-tracklist")
def search_album_tracklist_providers(
    artist: str = "",
    album: str = "",
    album_artist: str = "",
    user: str = Depends(app_state.verify_token),
):
    return audio_core.search_album_tracklists(artist=artist, album=album, album_artist=album_artist)


@router.get("/artist-search")
def search_artist_image_providers(
    artist: str = "",
    user: str = Depends(app_state.verify_token),
):
    return audio_core.search_artist_images(artist=artist)


@router.get("/track-number")
def search_track_number_providers(
    title: str = "",
    artist: str = "",
    album: str = "",
    album_artist: str = "",
    local_duration: float = 0.0,
    user: str = Depends(app_state.verify_token),
):
    return suggest_track_numbers(
        title=title,
        artist=artist,
        album=album,
        album_artist=album_artist,
        local_duration=local_duration,
    )


@router.get("/lyrics")
def search_lyrics_provider_candidates(
    artist: str = "",
    title: str = "",
    album: str = "",
    duration: float = 0.0,
    user: str = Depends(app_state.verify_token),
):
    return audio_core.search_lyrics_providers(
        artist=artist,
        title=title,
        album=album,
        duration=duration,
    )


@router.get("/album-editorial")
def search_album_editorial_candidates(
    artist: str = "",
    album: str = "",
    user: str = Depends(app_state.verify_token),
):
    return audio_core.search_album_editorial_info(artist=artist, album=album)