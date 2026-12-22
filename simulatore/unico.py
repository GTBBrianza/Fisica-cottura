"""Crea index.html, la pagina completa in un solo file, da sorgente.html e dai file .js.

Alcune anteprime (per esempio quella dei file nell'app di Claude) bloccano gli script
caricati da file separati e permettono solo il codice scritto nella pagina: per questo
index.html contiene tutto. Dopo aver modificato model.js, render.js, app.js o
sorgente.html, rigenera index.html con:

    python3 unico.py [destinazione.html]
"""
import pathlib, re, sys

qui = pathlib.Path(__file__).resolve().parent
html = (qui / 'sorgente.html').read_text(encoding='utf-8')
for nome in ('model.js', 'render.js', 'app.js'):
    js = (qui / nome).read_text(encoding='utf-8')
    if '</script' in js.lower():
        sys.exit(f'{nome} contiene </script: impossibile incorporarlo')
    html, n = re.subn(r'<script src="' + re.escape(nome) + r'(\?[^"]*)?"></script>', lambda m: '<script data-code="' + nome[:-3] + '">\n' + js + '\n</script>', html)
    if n != 1:
        sys.exit(f'{nome}: tag <script> non trovato')
dest = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else qui / 'index.html'
html = html.replace('<!DOCTYPE html>', '<!DOCTYPE html>\n<!-- File generato da unico.py: modifica sorgente.html e i file .js, poi rigenera. -->', 1)
dest.write_text(html, encoding='utf-8')
print(dest, len(html), 'caratteri')
