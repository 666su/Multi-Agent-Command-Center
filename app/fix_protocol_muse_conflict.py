import re, pathlib

p = pathlib.Path(r'D:\mcc-build\merge-0913\src-tauri\src\protocol_muse.rs')
s = p.read_text(encoding='utf-8')
m = re.search(r'<<<<<<< HEAD\n(.*?)\n=======\n(.*?)\n>>>>>>> upstream\n', s, re.S)
if not m:
    raise SystemExit('conflict not found')
head = m.group(1)
upstream = m.group(2)
# HEAD block is the body of the custom test, without its closing brace.
custom_test = head + '\n  }\n'
# Upstream block contains the bodies of three new tests; the first one lost
# its #[test] attribute to the common context line, so add it back.
upstream_tests = '  #[test]\n' + upstream + '\n'
replacement = custom_test + '\n' + upstream_tests
s = s[:m.start()] + replacement + s[m.end():]
p.write_text(s, encoding='utf-8')
print('fixed protocol_muse conflict')
