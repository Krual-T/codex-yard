import hljs from 'highlight.js/lib/common';
import arduino from 'highlight.js/lib/languages/arduino';
import clojure from 'highlight.js/lib/languages/clojure';
import dart from 'highlight.js/lib/languages/dart';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import dos from 'highlight.js/lib/languages/dos';
import haskell from 'highlight.js/lib/languages/haskell';
import latex from 'highlight.js/lib/languages/latex';
import lisp from 'highlight.js/lib/languages/lisp';
import mathematica from 'highlight.js/lib/languages/mathematica';
import matlab from 'highlight.js/lib/languages/matlab';
import nginx from 'highlight.js/lib/languages/nginx';
import ocaml from 'highlight.js/lib/languages/ocaml';
import pgsql from 'highlight.js/lib/languages/pgsql';
import powershell from 'highlight.js/lib/languages/powershell';
import scala from 'highlight.js/lib/languages/scala';
import typescript from 'highlight.js/lib/languages/typescript';
import verilog from 'highlight.js/lib/languages/verilog';

for (const [name, grammar] of Object.entries({
  arduino, clojure, dart, dockerfile, dos, haskell, latex, lisp, mathematica, matlab, nginx, ocaml, pgsql, powershell, scala, verilog,
})) hljs.registerLanguage(name, grammar);
hljs.registerLanguage('tsrx', core => {
  const grammar = typescript(core);
  return { ...grammar, name: 'TSRX', aliases: [], disableAutodetect: true, contains: [
    { scope: 'keyword', match: /@(?:\{|(?:if|else|for|empty|switch|case|default|try|pending|catch)\b)/ },
    ...grammar.contains,
  ] };
});
hljs.registerAliases('threejs', { languageName: 'javascript' });
hljs.registerAliases('commonlisp', { languageName: 'lisp' });
hljs.registerAliases('wolfram', { languageName: 'mathematica' });
hljs.registerAliases('recharts', { languageName: 'typescript' });
hljs.registerAliases('vue', { languageName: 'xml' });

export function highlightCode(code: string, language: string) {
  const name = language.trim().toLowerCase();
  return hljs.getLanguage(name)
    ? { language: name, html: hljs.highlight(code, { language: name }).value }
    : { language: 'plaintext', html: '' };
}
