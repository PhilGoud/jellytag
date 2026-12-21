import os
from .. import audio_core
from .. import state as app_state


def cleanup_orphan_directories(base_dir: str):
    """Supprime récursivement tout dossier ne contenant aucune piste audio ni sous-dossier valide."""
    if not os.path.isdir(base_dir) or not os.access(base_dir, os.W_OK):
        return
    if app_state.is_fixed_library_path(base_dir) or app_state.is_path_readonly(base_dir):
        return
    base_abs = os.path.abspath(base_dir)
    for root, _, _ in os.walk(base_dir, topdown=False):
        if os.path.abspath(root) == base_abs or app_state.is_fixed_library_path(root) or app_state.is_path_readonly(root):
            continue
        rel_parts = os.path.relpath(root, base_dir).split(os.sep)
        if any(part.startswith(".") for part in rel_parts):
            continue

        try:
            entries = os.listdir(root)
        except OSError:
            continue

        has_audio = any(
            os.path.isfile(os.path.join(root, e)) and e.lower().endswith(audio_core.AUDIO_EXTS)
            for e in entries
        )
        has_subdirs = any(
            os.path.isdir(os.path.join(root, e))
            for e in entries
        )

        if not has_audio and not has_subdirs:
            for e in entries:
                p = os.path.join(root, e)
                if os.path.isfile(p) or os.path.islink(p):
                    try:
                        os.remove(p)
                    except OSError:
                        pass
            try:
                os.rmdir(root)
            except OSError:
                pass