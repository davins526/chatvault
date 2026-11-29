import json
import zipfile

with zipfile.ZipFile('test-results/zip64-fixture.zip') as archive:
    assert archive.testzip() is None
    assert archive.read('кириллица/😀.txt').decode() == 'Привет, ZIP64! 😀\n'
    assert archive.read('empty') == b''
    assert archive.getinfo('chunks.bin').file_size == 8 * 1024 * 1024
    with archive.open('chunks.bin') as content:
        for i in range(128):
            assert content.read(65536) == bytes([i]) * 65536

with zipfile.ZipFile('test-results/browser-export.zip') as archive:
    assert archive.testzip() is None
    names = archive.namelist()
    assert len(names) == len(set(names)) == 6
    manifest = json.loads(archive.read('manifest.json'))
    assert manifest['exported'] == 2
    assert manifest['status'] == 'partial'
    for name in names:
        if name.endswith('/conversation.raw.json'):
            data = json.loads(archive.read(name))
            assert data['title'] == 'Одинаковое имя 😀'
            assert data['mapping']['m']['message']['content']['parts'][0] == 'Привет 😀' + 'x' * 200000
print('Python zipfile: ZIP64 CRC, UTF-8, contents, duplicate titles and partial manifest verified')
