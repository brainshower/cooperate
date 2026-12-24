#!/usr/bin/env bash
# Regenerates the Video Support e2e media fixtures (Test Plan §3). The tests
# only read the committed files; this needs ffmpeg (brew install ffmpeg) and is
# run by hand when a fixture must change. Every file stays under 300 KB.
set -euo pipefail
cd "$(dirname "$0")"

# colors.mp4 — 6 s, 320x180, H.264 + AAC 440 Hz tone. Second N is one solid
# colour (red, green, blue, yellow, magenta, cyan); a keyframe every 0.5 s so a
# seek lands on the exact colour.
colors=(red green blue yellow magenta cyan)
inputs=()
filter=""
for i in "${!colors[@]}"; do
  inputs+=(-f lavfi -i "color=c=${colors[$i]}:s=320x180:r=30:d=1")
  filter+="[$i:v]"
done
filter+="concat=n=${#colors[@]}:v=1:a=0[v]"
ffmpeg -y -loglevel error "${inputs[@]}" -f lavfi -i "sine=frequency=440:sample_rate=44100:duration=6" \
  -filter_complex "$filter" -map "[v]" -map "${#colors[@]}:a" \
  -c:v libx264 -profile:v baseline -pix_fmt yuv420p -g 15 -keyint_min 15 -sc_threshold 0 -b:v 120k \
  -c:a aac -b:a 64k -movflags +faststart -t 6 colors.mp4

# tone.m4a — 4 s AAC tone.
ffmpeg -y -loglevel error -f lavfi -i "sine=frequency=660:sample_rate=44100:duration=4" -c:a aac -b:a 64k tone.m4a

# undecodable.mp4 — an MPEG-2 video stream in MP4, which Chromium rejects.
ffmpeg -y -loglevel error -f lavfi -i "testsrc=s=320x180:r=25:d=2" -c:v mpeg2video -b:v 300k -f mp4 undecodable.mp4

# nopicture.mov — ProRes video (no Chromium decoder) with an AAC track, so the
# audio plays but there is no picture (videoWidth 0).
ffmpeg -y -loglevel error -f lavfi -i "color=c=gray:s=64x36:r=10:d=2" -f lavfi -i "sine=frequency=550:sample_rate=44100:duration=2" \
  -c:v prores_ks -profile:v 0 -c:a aac -b:a 48k -shortest nopicture.mov

ls -l colors.mp4 tone.m4a undecodable.mp4 nopicture.mov

# The transcript fixtures are plain text, written by hand, and not made here:
#   colors.vtt         one cue per colour second (Sam and Dana take turns);
#                      cue 4 (0:03) is the only one that says "export"
#   colors-srt/        the same timing as SRT; tests copy colors.mp4 beside it
#   sparse/colors.txt  a timestamp every 70 s: usable for search, no captions
#   nomatch/notes.md   a summary with no timestamps: never a transcript
