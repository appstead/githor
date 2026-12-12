# githor's pictures

- `banner.png`: the README's banner (2560×800, shown at 1280×400).
- `social-preview.png`: the repository's social preview (1280×640). Upload it in the repository's
  Settings → General → Social preview.

Made from:

- `hammer.py`: the hammer, a Blender scene rendered to `hammer.png` with a transparent background:
  `Blender -b --factory-startup --python hammer.py -- "$PWD/hammer.png" 900`.
- `card.html`: the hammer, the lightning (a git graph: a branch leaves the trunk and merges back) and the text;
  `?layout=social` or `?layout=banner`.
- `shoot.mjs`: shoots both layouts with headless Chrome at their exact size: `node shoot.mjs`.
