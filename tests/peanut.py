# Draws a test video: a peanut with only eyes and a mouth, first big and walking around, then small in a facecam
# over a moving game, then a part with nobody.   python3 peanut.py out.mp4 truth.json
import json, math, subprocess, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
W, H, FPS = 1280, 720, 15
rng = np.random.default_rng(3)
def peanut():
    im = Image.new('RGBA', (600, 900)); d = ImageDraw.Draw(im)
    d.ellipse((90, 20, 510, 470), fill=(201, 152, 92)); d.ellipse((60, 380, 540, 880), fill=(196, 146, 86)); d.rectangle((130, 330, 470, 520), fill=(199, 149, 89))
    for x in range(120, 500, 38):
        for y in range(60, 860, 46): d.arc((x - 16, y - 20, x + 16, y + 20), 20, 200, fill=(160, 112, 60), width=5)
    im = im.filter(ImageFilter.GaussianBlur(1.5)); f = Image.new('RGBA', im.size); d = ImageDraw.Draw(f)
    for cx in (215, 385):  # eyes, with the skin around them
        d.ellipse((cx - 72, 170, cx + 72, 270), fill=(222, 172, 142, 255)); d.ellipse((cx - 48, 196, cx + 48, 246), fill=(245, 242, 238, 255))
        d.ellipse((cx - 22, 198, cx + 22, 244), fill=(82, 58, 40, 255)); d.ellipse((cx - 10, 210, cx + 10, 232), fill=(12, 10, 10, 255)); d.ellipse((cx - 14, 206, cx - 6, 214), fill=(255, 255, 255, 255))
        d.arc((cx - 52, 188, cx + 52, 250), 185, 355, fill=(70, 45, 35, 255), width=7); d.arc((cx - 66, 150, cx + 66, 230), 205, 335, fill=(60, 40, 28, 255), width=13)
    d.ellipse((205, 320, 395, 430), fill=(220, 168, 140, 255)); d.ellipse((225, 338, 375, 412), fill=(186, 92, 88, 255)); d.ellipse((243, 354, 357, 398), fill=(70, 20, 22, 255)); d.rectangle((258, 355, 342, 368), fill=(244, 240, 232, 255))
    im.alpha_composite(f.filter(ImageFilter.GaussianBlur(1.8))); return im
P = peanut(); EYES = (300 / 600, 275 / 900)  # between the eyes and the mouth
small = Image.fromarray(rng.integers(40, 170, (24, 48, 3), dtype=np.uint8)).resize((2 * W, H), Image.BICUBIC)
def place(img, h, cx, cy, tilt):
    p = P.resize((int(h * 600 / 900), h), Image.LANCZOS); x, y = int(cx - EYES[0] * p.width), int(cy - EYES[1] * p.height)
    p = p.rotate(tilt, center=(EYES[0] * p.width, EYES[1] * p.height), resample=Image.BICUBIC); img.paste(p, (x, y), p)
out, truth = sys.argv[1], []
ff = subprocess.Popen(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-', '-f', 'lavfi', '-i', 'sine=f=220:d=36', '-shortest', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-g', '60', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out], stdin=subprocess.PIPE)
for n in range(36 * FPS):
    t = n / FPS; img = small.crop((int(t * 70) % W, 0, int(t * 70) % W + W, H)); d = ImageDraw.Draw(img); cx = cy = None
    car = int((t * 260) % (W + 200)) - 200; d.rectangle((car, 560, car + 150, 620), fill=(210, 40, 40)); d.ellipse((car + 15, 605, car + 50, 640), fill=(20, 20, 20)); d.ellipse((car + 100, 605, car + 135, 640), fill=(20, 20, 20))
    if t < 14:  # big, walks left -> right -> middle
        k = [(0, 260), (4, 260), (6, 1000), (9, 1000), (11, 640), (14, 640)]; cx = float(np.interp(t, *zip(*k))); cy = 250 + 60 * math.sin(t * 0.8); place(img, 620, cx, cy, 5 * math.sin(t * 2))
    elif t < 28:  # small, in a facecam bottom left
        cam = Image.new('RGB', (320, 220), (38, 44, 62)); cx0 = 160 + 45 * math.sin(t * 0.7); place(cam, 270, cx0, 95, 4 * math.sin(t * 2)); img.paste(cam, (20, 480)); cx, cy = 20 + cx0, 480 + 95
    truth.append([round(t, 3), cx and round(cx / W, 4), cy and round(cy / H, 4)]); ff.stdin.write(img.tobytes())
ff.stdin.close(); ff.wait(); json.dump(truth, open(sys.argv[2], 'w'))
