#!/bin/sh
# Builds the Jekyll source for the project site in _site_src from site/, the README, the docs,
# the eval results and out/report.html. Run `npm run report:html` first.
set -eu
rm -rf _site_src
cp -R site _site_src
{ printf -- '---\ntitle: Guide\n---\n'; sed -e '1s/^# flake-warden$/# Guide/' -e '/^The docs are at \[flake-warden.coldlabs.app\]/d' README.md; } > _site_src/guide.md
cp LICENSE _site_src/
# GitHub's Jekyll skips these two names unless they have front matter.
for f in CONTRIBUTING:Contributing CODE_OF_CONDUCT:'Code of conduct'; do
  { printf -- '---\ntitle: %s\n---\n' "${f#*:}"; cat "${f%%:*}.md"; } > "_site_src/${f%%:*}.md"
done
cp -R docs _site_src/docs
for d in eval/results*/; do mkdir -p "_site_src/$d" && cp "$d/README.md" "_site_src/$d"; done
cp out/report.html _site_src/report.html
