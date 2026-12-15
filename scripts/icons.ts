import sharp from 'sharp'

const rows = [['#ff6b6b', 3], ['#ffd93d', 2], ['#74c0fc', 1]] as const
const shapes = rows.flatMap(([color, count], r) => {
  const y = 128 + r * 92
  const tiles = Array.from({ length: count }, (_, i) => `<rect x="${194 + i * 74}" y="${y}" width="64" height="72" rx="12" fill="#41444d"/>`)
  return [`<rect x="106" y="${y}" width="78" height="72" rx="12" fill="${color}"/>`, ...tiles]
})
const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="#17181c"/>${shapes.join('')}</svg>`)
for (const size of [192, 512]) await sharp(svg).resize(size).png().toFile(`public/icon-${size}.png`)
