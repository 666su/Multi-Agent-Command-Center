from PIL import Image, ImageDraw
import os

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def make_icon(size):
    img = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    pad = max(1, size // 16)
    radius = max(2, size // 5)
    # dark rounded background
    d.rounded_rectangle([pad, pad, size - pad - 1, size - pad - 1], radius=radius, fill=(14, 17, 23, 255))
    # gradient circle
    circle_box = [size * 0.16, size * 0.16, size * 0.84, size * 0.84]
    grad = Image.new('RGB', (size, size), (0, 0, 0))
    gd = ImageDraw.Draw(grad)
    for y in range(size):
        t = y / max(1, size - 1)
        r = int(91 + (124 - 91) * t)
        g = int(140 + (92 - 140) * t)
        b = int(255 + (255 - 255) * t)
        gd.line([(0, y), (size, y)], fill=(r, g, b))
    mask = Image.new('L', (size, size), 0)
    md = ImageDraw.Draw(mask)
    md.ellipse(circle_box, fill=255)
    img.paste(grad, (0, 0), mask)
    # white diamond
    cx, cy = size / 2, size / 2
    r = size * 0.20
    diamond = [(cx, cy - r), (cx + r * 0.78, cy), (cx, cy + r), (cx - r * 0.78, cy)]
    d.polygon(diamond, fill=(255, 255, 255, 245))
    # inner dark diamond cut
    r2 = size * 0.085
    inner = [(cx, cy - r2), (cx + r2 * 0.78, cy), (cx, cy + r2), (cx - r2 * 0.78, cy)]
    d.polygon(inner, fill=(20, 24, 34, 255))
    return img


def save_all():
    build = os.path.join(BASE, 'build')
    os.makedirs(build, exist_ok=True)
    png = make_icon(512)
    png.save(os.path.join(build, 'icon.png'))
    ico_sizes = [16, 24, 32, 48, 64, 128, 256]
    png.save(os.path.join(build, 'icon.ico'), sizes=[(s, s) for s in ico_sizes])
    # Android mipmaps
    android = os.path.join(BASE, 'mobile', 'android', 'res')
    for name, size in [('mdpi', 48), ('hdpi', 72), ('xhdpi', 96), ('xxhdpi', 144), ('xxxhdpi', 192)]:
        d = os.path.join(android, f'mipmap-{name}')
        os.makedirs(d, exist_ok=True)
        make_icon(size).save(os.path.join(d, 'ic_launcher.png'))
    print('icons written')


if __name__ == '__main__':
    save_all()
