# SELECTA (formerly WAVEGRAB)

Windows app for getting music ready to play: download DJ mixes and audio, convert video to MP3, split mixes into tracks, filter by genre, remove duplicate songs, and make clean (radio) edits of songs.

**Clean edit** listens to each song on the computer (whisper.cpp, downloaded on first use with its word model), marks the curse words on the user's list, including patois spellings, and saves "Song (Clean)" with the voice reversed or muted so the beat keeps playing.


**Updates:** the installed app checks the `app/` folder here (`app/manifest.json`) and downloads newer app files by itself; they apply on the next restart. To publish an update, change the source files, raise `version` in `package.json`, and run `python3 make_update.py` to rebuild `app/`.

A new installer is only needed when Electron or the bundled libraries change (`minShell` in the manifest).
