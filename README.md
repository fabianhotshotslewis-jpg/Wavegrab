# WAVEGRAB

Windows app for downloading DJ mixes and audio, converting video to MP3, splitting mixes into tracks, filtering by genre, and removing duplicate songs.

**Updates:** the installed app checks the `app/` folder here (`app/manifest.json`) and downloads newer app files by itself; they apply on the next restart. To publish an update, change the source files, raise `version` in `package.json`, and run `python3 make_update.py` to rebuild `app/`.

A new installer is only needed when Electron or the bundled libraries change (`minShell` in the manifest).
