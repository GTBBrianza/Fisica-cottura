"""Crea una versione in un solo file HTML (script incorporati), comoda da condividere.

Uso: python3 unico.py [destinazione.html]
"""
import pathlib, re, sys

qui = pathlib.Path(__file__).resolve().parent
html = (qui / 'index.html').read_text(encoding='utf-8')
for nome in ('model.js', 'render.js', 'app.js'):
    js = (qui / nome).read_text(encoding='utf-8')
    if '</script' in js.lower():
        sys.exit(f'{nome} contiene </script: impossibile incorporarlo')
    html, n = re.subn(r'<script src="' + re.escape(nome) + r'(\?[^"]*)?"></script>', lambda m: '<script data-code="' + nome[:-3] + '">\n' + js + '\n</script>', html)
    if n != 1:
        sys.exit(f'{nome}: tag <script> non trovato')
dest = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else qui / 'simulatore-unico.html'
dest.write_text(html, encoding='utf-8')
print(dest, len(html), 'caratteri')
