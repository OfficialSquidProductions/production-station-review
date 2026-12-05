"""Read screenplay paragraphs from Fade In's Open Screenplay Format archive."""
from io import BytesIO
import re
import xml.etree.ElementTree as ET
from zipfile import BadZipFile, ZipFile

MAX_DOCUMENT = 16 * 1024 * 1024
_STYLE_KEYS = ('basestyle', 'baseStyleName', 'basestylename')


def screenplay_xml(raw):
    try:
        with ZipFile(BytesIO(raw)) as archive:
            entries = [entry for entry in archive.infolist() if entry.filename == 'document.xml']
            if len(entries) != 1 or entries[0].file_size > MAX_DOCUMENT:
                raise ValueError('Choose a Fade In archive with one document.xml under 16 MB.')
            with archive.open(entries[0]) as document:
                xml = document.read(MAX_DOCUMENT + 1)
    except (BadZipFile, RuntimeError, NotImplementedError, EOFError) as error:
        raise ValueError('This is not a readable native Fade In archive.') from error
    if not xml or len(xml) > MAX_DOCUMENT:
        raise ValueError('The Fade In screenplay is empty or larger than 16 MB.')
    return xml.decode('utf-8-sig')


def _base_style(attributes):
    return next((attributes[key] for key in _STYLE_KEYS if attributes.get(key)), '')


def screenplay_records(text):
    # The official SDK defines typed paragraphs and an optional sequence of text runs.
    if re.search(r'<!\s*(DOCTYPE|ENTITY)\b', text, flags=re.I):
        raise ValueError('Fade In documents containing XML entities are not supported.')
    try:
        root = ET.fromstring(text)
    except ET.ParseError as error:
        raise ValueError('This Fade In screenplay contains invalid XML.') from error
    content = root.find('paragraphs')
    if root.tag != 'document' or root.get('type') != 'Open Screenplay Format document' or content is None:
        raise ValueError('No Open Screenplay Format paragraphs found in this Fade In screenplay.')
    styles = {node.get('name'): _base_style(node.attrib) for node in root.findall('./styles/style')}
    records = []
    page = '1'
    for para in content.findall('para'):
        style = para.find('style')
        kind = _base_style(style.attrib) if style is not None else ''
        seen = set()
        while kind in styles and kind not in seen and kind not in ('Scene Heading', 'Character', 'Dialogue', 'Parenthetical', 'Transition', 'Action'):
            seen.add(kind)
            kind = styles[kind]
        value = ''.join(''.join(run.itertext()) for run in para.findall('text')).strip()
        page = para.get('page_number') or page
        number = para.get('scene_number') or para.get('number')
        records.append((value, kind or 'Action', number, page))
    return records
