"""Builds the Telegram profile picture (640x640) and description banner (640x360) from assets/logo-original.png."""
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageChops
import os
A = os.path.join(os.path.dirname(__file__), '..', 'assets')
logo = Image.open(os.path.join(A, 'logo-original.png')).convert('RGBA')
alpha = logo.split()[3]

def crisp_mask(width):
    """Resize the logo's alpha to `width` px wide with sharp, anti-aliased edges (source is only 252px)."""
    w, h = alpha.size
    big = alpha.resize((w * 8, h * 8), Image.LANCZOS).filter(ImageFilter.GaussianBlur(2.2))
    big = big.point(lambda v: max(0, min(255, int((v - 118) * 3.2))))     # re-sharpen the edge
    th = round(width * h / w)
    return big.resize((width, th), Image.LANCZOS)

def radial(size, inner, outer, center=(0.5, 0.5), power=1.0):
    g = Image.radial_gradient('L').resize(size, Image.BICUBIC)            # 0 centre -> 255 edge
    g = g.point(lambda v: int(255 * (v / 255) ** power))
    a = Image.new('RGB', size, inner); b = Image.new('RGB', size, outer)
    return Image.composite(b, a, g)

def paste_logo(canvas, mask, xy, color):
    canvas.paste(Image.new('RGB', mask.size, color), xy, mask)

# ---------- profile picture: white logo on brand-blue ----------
S = 640
av = radial((S, S), (79, 140, 255), (22, 62, 190), power=1.15)
m = crisp_mask(int(S * 0.66))
x, y = (S - m.width) // 2 - 6, (S - m.height) // 2
glow = Image.new('L', (S, S), 0); glow.paste(m, (x, y)); glow = glow.filter(ImageFilter.GaussianBlur(26))
av.paste(Image.new('RGB', (S, S), (120, 170, 255)), (0, 0), glow.point(lambda v: v // 3))   # soft halo
paste_logo(av, m, (x, y), (255, 255, 255))
av.save(os.path.join(A, 'bot-avatar.png'))

# ---------- description banner 640x360 ----------
W, H = 640, 360
bn = radial((W, H), (24, 40, 84), (8, 13, 28), power=0.9)
glow = Image.new('L', (W, H), 0)
ImageDraw.Draw(glow).ellipse((-40, 40, 330, 330), fill=255)
bn.paste(Image.new('RGB', (W, H), (37, 99, 235)), (0, 0), glow.filter(ImageFilter.GaussianBlur(70)).point(lambda v: int(v * 0.55)))
m = crisp_mask(190)
lx, ly = 52, (H - m.height) // 2 - 6
paste_logo(bn, m, (lx, ly), (255, 255, 255))
d = ImageDraw.Draw(bn)
def font(names, size):
    for n in names:
        try: return ImageFont.truetype(os.path.join('C:/Windows/Fonts', n), size)
        except OSError: pass
    return ImageFont.load_default()
title = font(['segoeuib.ttf', 'arialbd.ttf'], 74)
sub = font(['segoeui.ttf', 'arial.ttf'], 25)
chip = font(['segoeuisb.ttf', 'segoeuib.ttf', 'arialbd.ttf'], 15)
tx = 276
d.text((tx, 92), 'Rello', font=title, fill=(255, 255, 255))
d.text((tx + 2, 184), 'Find it. Save it. Post it.', font=sub, fill=(190, 208, 245))
d.text((tx + 2, 218), 'Your social media desk, inside Telegram.', font=ImageFont.truetype(os.path.join('C:/Windows/Fonts', 'segoeui.ttf'), 18) if os.path.exists('C:/Windows/Fonts/segoeui.ttf') else sub, fill=(130, 156, 214))
cx = tx + 2
for label in ['TikTok', 'YouTube', 'Instagram', 'X']:
    tw = d.textlength(label, font=chip)
    d.rounded_rectangle((cx, 270, cx + tw + 20, 298), radius=14, outline=(70, 108, 205), width=2, fill=(18, 32, 70))
    d.text((cx + 10, 274), label, font=chip, fill=(200, 216, 250))
    cx += tw + 20 + 8
assert cx - 8 <= W - 28, f'chips overflow: {cx}'
bn.save(os.path.join(A, 'description-banner.png'))
print('done', av.size, bn.size)
