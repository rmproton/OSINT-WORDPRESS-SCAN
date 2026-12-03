#!/usr/bin/env python3
"""Generate the placeholder uploads tree in docs/sample-site.

It backs the built-in demo (www-test.tool-demonstration.com) and the offline
example in the README. Each "photo" is an SVG plus WordPress-style resized
copies (-150x150, -300x225, -768x576, -1024x768), laid out as uploads/YEAR/MONTH/.
"""
import os
import shutil

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'sample-site', 'wp-content', 'uploads')

PALETTE = ['#3dd68c', '#00d4ff', '#ff6b35', '#9b6bff', '#ffc23d', '#ff5d8f', '#4ecdc4', '#f67280']

PHOTOS = {
    '2024/09': ['golden-hour', 'rooftop-garden', 'quiet-library'],
    '2024/06': ['city-skyline', 'forest-trail', 'ocean-reef'],
    '2024/03': ['desert-dunes', 'harbor-lights', 'mountain-sunrise'],
    '2023/11': ['autumn-park', 'night-market'],
    '2023/08': ['summer-festival', 'lighthouse-coast', 'vineyard-rows'],
    '2023/04': ['spring-blossoms', 'river-bend'],
    '2022/12': ['winter-cabin', 'snowy-street'],
    '2022/05': ['coffee-roastery', 'old-town-square', 'meadow-walk'],
}

VARIANTS = [(None, 1600, 1200), ((150, 150), 150, 150), ((300, 225), 300, 225),
            ((768, 576), 768, 576), ((1024, 768), 1024, 768)]


def svg(label, c1, c2, w, h):
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 800 600">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="{c1}"/><stop offset="1" stop-color="{c2}"/></linearGradient></defs>
  <rect width="800" height="600" fill="#0d0d10"/>
  <rect x="40" y="40" width="720" height="520" rx="18" fill="url(#g)" opacity="0.85"/>
  <text x="400" y="300" font-family="monospace" font-size="54" font-weight="700" fill="#0d0d10" text-anchor="middle">{label}</text>
  <text x="400" y="360" font-family="monospace" font-size="24" fill="#0d0d10" text-anchor="middle" opacity="0.7">{w}x{h}</text>
</svg>
'''


def main():
    shutil.rmtree(ROOT, ignore_errors=True)
    count = 0
    for folder, names in PHOTOS.items():
        os.makedirs(os.path.join(ROOT, folder), exist_ok=True)
        for name in names:
            seed = sum(map(ord, name))
            c1, c2 = PALETTE[seed % 8], PALETTE[(seed + 3) % 8]
            for dims, w, h in VARIANTS:
                suffix = f'-{dims[0]}x{dims[1]}' if dims else ''
                with open(os.path.join(ROOT, folder, f'{name}{suffix}.svg'), 'w') as f:
                    f.write(svg(name, c1, c2, w, h))
            count += 1
    print(f'{count} photos, {count * len(VARIANTS)} files in {ROOT}')


if __name__ == '__main__':
    main()
