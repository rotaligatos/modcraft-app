# Builds Cutting-List-Template.xlsx — the file behind Designers Support > Cutting List > Download Excel template.
#   python tools/build_cutlist_template.py
# The upload (MCL.uploadExcel in index.html) reads:
#   Cutting List   — by HEADER (any order); header row must be among the first 15 rows.
#   HPL Lamination — by POSITION, header in row 1 (Width before Length is detected).
#   Hardware       — by POSITION, header in row 1: Item, Qty, Unit, Notes, Cabinet.
# So: keep the headers exactly as below and in row 1, and leave the data sheets EMPTY (examples go on
# "How to fill"; anything left on a data sheet is imported). Extra columns (Area) and sheets are ignored.
#
# The MSSI website's template comes from the same script (2026-12-19), so both look and read alike:
#   python tools/build_cutlist_template.py --site mssi      -> ../MSSI Webpage/MSSI-Cutting-List-Template.xlsx
# It differs only in colours, wording, the website's own Part/Services lists (MSSI Webpage/tools/lists.json),
# the "Grain (L/W/N)" heading, and a 4-column Hardware tab (the website reads Item, Qty, Unit, Notes).
import argparse
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.utils import get_column_letter
from openpyxl.workbook.properties import CalcProperties

ap = argparse.ArgumentParser()
ap.add_argument('--site', choices=['modcraft', 'mssi'], default='modcraft')
ARGS = ap.parse_args()
MSSI = ARGS.site == 'mssi'
HERE = __import__('os').path.dirname(__import__('os').path.abspath(__file__))
WEB = __import__('os').path.join(HERE, '..', '..', 'MSSI Webpage')
OUT = __import__('os').path.join(WEB, 'MSSI-Cutting-List-Template.xlsx') if MSSI else 'Cutting-List-Template.xlsx'
ROWS = 500                      # prepared data rows per sheet
NAVY, LIGHT, BAND, GREY = ('1F2621' if MSSI else '1F3A5F'), 'EAF0F7', 'F7F9FC', '6B7280'
APP = 'MSSI' if MSSI else 'Modcraft'
UPLOAD_AT = ('the MSSI order form: Cutting list step › Upload filled Excel' if MSSI
             else 'Modcraft: Designers Support › Cutting List › Upload filled Excel')
GRAIN_HDR = 'Grain (L/W/N)' if MSSI else 'Grain (L/W)'
thin = Side(style='thin', color='C9D3E0')
BORDER = Border(left=thin, right=thin, top=thin, bottom=thin)
HEAD_FONT = Font(bold=True, color='FFFFFF', size=10)
HEAD_FILL = PatternFill('solid', fgColor=NAVY)
AUTO_FILL = PatternFill('solid', fgColor='EEF2F6')
BAND_FILL = PatternFill('solid', fgColor=BAND)

PARTS = ['Side panel', 'Top panel', 'Bottom panel', 'Top rail', 'Back panel', 'Fixed shelf', 'Adjustable shelf',
         'Partition', 'Door', 'Drawer front', 'Drawer side', 'Drawer back', 'Drawer bottom', 'Filler', 'Toe kick',
         'Worktop', 'Other']
# The services dropdown: tools/cutlist_services.json = the live price list (price_services) without cutting,
# edge banding, HPL lamination, cutting list preparation and minimum charges (all computed from the rows).
# Refresh it from the price list when services are added or renamed, then run this script again.
import json, os
SERVICES = sorted([tuple(x) for x in json.load(open(os.path.join(os.path.dirname(__file__), 'cutlist_services.json'), encoding='utf-8'))], key=lambda x: x[0].lower())
if MSSI:   # the website offers its own lists (what its order form knows)
    _L = json.load(open(os.path.join(WEB, 'tools', 'lists.json'), encoding='utf-8'))
    PARTS = _L['parts']
    SERVICES = sorted([tuple(x) for x in _L['services']], key=lambda x: x[0].lower())
EDGE = [('1L', 'one long edge'), ('2L', 'both long edges'), ('1S', 'one short edge'), ('2S', 'both short edges'),
        ('1L 1S', 'one long + one short'), ('2L 1S', 'both long + one short'), ('1L 2S', 'one long + both short'),
        ('4S', 'all round'), ('(blank)', 'no banding')]


def header(ws, cols, height=34):
    for i, (name, width, note) in enumerate(cols, 1):
        c = ws.cell(row=1, column=i, value=name)
        c.font, c.fill, c.border = HEAD_FONT, HEAD_FILL, BORDER
        c.alignment = Alignment(horizontal='center', vertical='center', wrap_text=True)
        ws.column_dimensions[get_column_letter(i)].width = width
    ws.row_dimensions[1].height = height
    ws.freeze_panes = 'A2'
    ws.sheet_view.zoomScale = 100
    ws.print_title_rows = '1:1'
    ws.page_setup.orientation = 'landscape'
    ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = 1, 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True


def body(ws, ncols, formats, auto_cols=()):
    for r in range(2, ROWS + 2):
        ws.row_dimensions[r].height = 18
        for col in range(1, ncols + 1):
            c = ws.cell(row=r, column=col)
            c.border = BORDER
            c.fill = AUTO_FILL if col in auto_cols else (BAND_FILL if r % 2 == 1 else PatternFill())
            fmt, align = formats.get(col, ('@', 'left'))
            c.number_format = fmt
            c.alignment = Alignment(horizontal=align, vertical='center')


def dv(ws, kind, rng, title, msg, **kw):
    v = DataValidation(type=kind, allow_blank=True, showErrorMessage=True, showInputMessage=True,
                       errorStyle=kw.pop('style', 'warning'), errorTitle=title, error=kw.pop('err', msg),
                       promptTitle=title, prompt=msg, **kw)
    ws.add_data_validation(v)
    v.add(rng)


wb = openpyxl.Workbook()

# ── How to fill ──────────────────────────────────────────────────────────────────────────────
how = wb.active
how.title = 'How to fill'
how.sheet_view.showGridLines = False
how.column_dimensions['A'].width = 3
for col, w in zip('BCDEFGHIJKLM', [24, 12, 36, 10, 7, 10, 10, 10, 40, 9, 30, 26]):
    how.column_dimensions[col].width = w
r = 2
how.cell(row=r, column=2, value=('MSSI — ' if MSSI else '') + 'Cutting List — how to fill this template').font = Font(bold=True, size=16, color=NAVY)
r += 1
how.cell(row=r, column=2, value='Fill the Cutting List, HPL Lamination and Hardware tabs, save, then upload it in ' + UPLOAD_AT + '.').font = Font(color=GREY)
steps = [
    ('1', 'Cutting List tab', 'One row per part. Width and Length in mm, Qty = how many identical pieces. Width is across, Length along the grain.'),
    ('2', 'Material', ('Type the catalogue name, e.g. Bleached Chestnut PB 4x8 1F (18mm, Crosscut). Search names in the order form: the material field looks them up as you type. A name we do not know still comes through and our estimator checks it.' if MSSI else
                   'Type the Modcraft catalogue name, e.g. Bleached Chestnut PB 4x8 1F (18mm, Crosscut). A name the catalogue does not know still comes through and is flagged for checking.')),
    ('3', 'Edge Band', 'Pick the code from the dropdown (see the table below). Leave blank for no banding.'),
    ('4', 'Grain', 'L = along the length, W = along the width, N = no grain (plain colour, may be turned). Blank = the job setting.'),
    ('5', 'Services', 'Extra work only, e.g. boring or grooving — see Services below. Do NOT add cutting or edge banding: they are computed.'),
    ('6', 'Grey columns', 'Area (m²) and the Summary tab compute themselves. Do not type in them.'),
    ('7', 'Rows and columns', 'Add as many rows as you need. Do not rename the column headings.'),
]
r += 2
for n, t, d in steps:
    a = how.cell(row=r, column=2, value=n + '.  ' + t)
    a.font, a.alignment = Font(bold=True, color=NAVY), Alignment(vertical='center')
    c = how.cell(row=r, column=4, value=d)
    c.alignment = Alignment(wrap_text=True, vertical='center')
    how.merge_cells(start_row=r, start_column=4, end_row=r, end_column=13)
    how.row_dimensions[r].height = 22
    r += 1
r += 1
how.cell(row=r, column=2, value='Services (column K)').font = Font(bold=True, size=12, color=NAVY)
svc_help = [
    ('Pick from the list', ('The dropdown lists the services you can ask for. Cutting and edge banding are not there: we compute them from the size and edge code.' if MSSI else
                            'The dropdown lists every service in the price list that you may need to add. Cutting and edge banding are not there: they are computed from the size and edge code.')),
    ('Several on one part', 'Type them in one cell, separated by commas, e.g.  Boring 35mm (Hinges) x 4 holes, Handgrab Groove'),
    ('Boring', 'Add the number of holes on ONE piece after the name, e.g.  Boring 35mm (Hinges) x 4 holes'),
    ('Grooving, tapering, special cut', ('Just pick the service. After upload, the order form asks where the groove runs, or what is cut (rounded corners, notches, an opening), and we work out the metres.' if MSSI else
                                         'Just pick the service. After upload, Modcraft asks where the groove or taper runs, or what is cut, and computes the metres.')),
    ('Other services', ('Just pick the service. The order form asks for the quantity after upload if it needs one.' if MSSI else
                        'Just pick the service. Modcraft asks for the quantity after upload if it needs one.')),
]
for t, d in svc_help:
    r += 1
    a = how.cell(row=r, column=2, value=t)
    a.font, a.alignment = Font(bold=True, color=NAVY), Alignment(vertical='center')
    c = how.cell(row=r, column=4, value=d)
    c.alignment = Alignment(wrap_text=True, vertical='center')
    how.merge_cells(start_row=r, start_column=4, end_row=r, end_column=13)
    how.row_dimensions[r].height = 22
r += 2
how.cell(row=r, column=2, value='Example rows').font = Font(bold=True, size=12, color=NAVY)
r += 1
ex_hdr = ['Group (cabinet/area)', 'Part', 'Material SKU', 'Thickness (mm)', 'Qty', 'Width (mm)', 'Length (mm)',
          'Edge Band', 'Edge Material', GRAIN_HDR, 'Services', 'Remarks']
ex = [['Kitchen — Base Cabinet 1', 'Side panel', 'Real White PB 4x8 2F (18mm, Matte)', 18, 2, 560, 720, '1L 1S',
       'Bamboo .5mmx22mm Matte PVC Premium Edgeband', 'L', 'Boring 35mm (Hinges) x 4 holes', 'hinge side is the left edge'],
      ['Kitchen — Base Cabinet 1', 'Door', 'Walnut 259 PB 4x8 2F (18mm, Matte)', 18, 2, 296, 716, '4S',
       'Bamboo .5mmx22mm Matte PVC Premium Edgeband', 'L', '', '']]
for i, h in enumerate(ex_hdr):
    c = how.cell(row=r, column=2 + i, value=h)
    c.font, c.fill, c.border = HEAD_FONT, HEAD_FILL, BORDER
    c.alignment = Alignment(horizontal='center', vertical='center', wrap_text=True)
how.row_dimensions[r].height = 30
for row in ex:
    r += 1
    for i, v in enumerate(row):
        c = how.cell(row=r, column=2 + i, value=v)
        c.border = BORDER
        c.alignment = Alignment(vertical='center', horizontal='right' if isinstance(v, (int, float)) else 'left')
r += 2
how.cell(row=r, column=2, value='Edge codes').font = Font(bold=True, size=12, color=NAVY)
r += 1
for i, h in enumerate(['Code', 'Meaning']):
    c = how.cell(row=r, column=2 + i * 2, value=h)
    c.font, c.fill, c.border = HEAD_FONT, HEAD_FILL, BORDER
how.merge_cells(start_row=r, start_column=2, end_row=r, end_column=3)
how.merge_cells(start_row=r, start_column=4, end_row=r, end_column=6)
for code, meaning in EDGE:
    r += 1
    how.cell(row=r, column=2, value=code).border = BORDER
    how.cell(row=r, column=4, value=meaning).border = BORDER
    how.merge_cells(start_row=r, start_column=2, end_row=r, end_column=3)
    how.merge_cells(start_row=r, start_column=4, end_row=r, end_column=6)
r += 2
how.page_setup.orientation = 'landscape'
how.page_setup.fitToWidth, how.page_setup.fitToHeight = 1, 1
how.sheet_properties.pageSetUpPr.fitToPage = True
how.cell(row=r, column=2, value='L = long side, S = short side, counted on the piece itself, so it does not matter which size you put in Width or Length.').font = Font(italic=True, color=GREY)

# ── Cutting List ─────────────────────────────────────────────────────────────────────────────
cl = wb.create_sheet('Cutting List')
cols = [('Group (cabinet/area)', 24, ''), ('Part', 18, ''), ('Material SKU', 44, ''), ('Thickness (mm)', 11, ''),
        ('Qty', 7, ''), ('Width (mm)', 11, ''), ('Length (mm)', 11, ''), ('Edge Band', 10, ''),
        ('Edge Material', 34, ''), (GRAIN_HDR, 9, ''), ('Services', 32, ''), ('Remarks', 30, ''),
        ('Area (m²) — auto', 12, '')]
header(cl, cols)
num = ('#,##0', 'right')
body(cl, len(cols), {4: ('General', 'right'), 5: num, 6: num, 7: num, 8: ('@', 'center'), 10: ('@', 'center'),
                     13: ('0.000', 'right')}, auto_cols=(13,))
for rr in range(2, ROWS + 2):
    cl.cell(row=rr, column=13, value='=IF(AND(N(E{0})>0,N(F{0})>0,N(G{0})>0),E{0}*F{0}*G{0}/1000000,"")'.format(rr))
last = ROWS + 1
dv(cl, 'list', 'B2:B%d' % last, 'Part', 'Pick a part name or type your own.', formula1="Lists!$A$2:$A$%d" % (len(PARTS) + 1))
dv(cl, 'decimal', 'D2:D%d' % last, 'Thickness', 'Board thickness in mm, e.g. 18.', operator='between', formula1='1', formula2='100')
dv(cl, 'whole', 'E2:E%d' % last, 'Qty', 'How many identical pieces (whole number).', operator='between', formula1='1', formula2='9999', style='stop', err='Qty must be a whole number from 1.')
dv(cl, 'decimal', 'F2:G%d' % last, 'Size in mm', 'Width and Length in millimetres, e.g. 560.', operator='between', formula1='1', formula2='6000')
dv(cl, 'list', 'H2:H%d' % last, 'Edge Band', 'Pick an edge code. Blank = no banding.', formula1='"1L,2L,1S,2S,1L 1S,2L 1S,1L 2S,4S"', style='stop', err='Pick a code from the list (or leave blank).')
dv(cl, 'list', 'J2:J%d' % last, 'Grain', 'L = along length, W = along width, N = no grain. Blank = job setting.', formula1='"L,W,N"', style='stop', err='Use L, W or N (or leave blank).')
dv(cl, 'list', 'K2:K%d' % last, 'Services', 'Extra work only (no cutting or edge banding). You can also type.', formula1="Lists!$B$2:$B$%d" % (len(SERVICES) + 1))

# ── HPL Lamination ───────────────────────────────────────────────────────────────────────────
hp = wb.create_sheet('HPL Lamination')
hcols = [('Substrate', 30, ''), ('HPL finish', 30, ''), ('Faces', 8, ''), ('Width (mm)', 11, ''), ('Length (mm)', 11, ''),
         ('Qty', 7, ''), ('Cut to size (Y/N)', 11, ''), ('Client supplies HPL (Y/N)', 12, ''),
         ('Client supplies board (Y/N)', 12, ''), ('Other side finish (2F, if a different colour)', 30, '')]
header(hp, hcols, height=44)
body(hp, len(hcols), {3: ('@', 'center'), 4: num, 5: num, 6: num, 7: ('@', 'center'), 8: ('@', 'center'), 9: ('@', 'center')})
dv(hp, 'list', 'C2:C%d' % last, 'Faces', '1F = HPL on one side, 2F = both sides.', formula1='"1F,2F"', style='stop', err='Use 1F or 2F.')
dv(hp, 'decimal', 'D2:E%d' % last, 'Size in mm', 'Board size in mm, e.g. 1220 x 2440.', operator='between', formula1='1', formula2='6000')
dv(hp, 'whole', 'F2:F%d' % last, 'Qty', 'How many boards (whole number).', operator='between', formula1='1', formula2='9999', style='stop', err='Qty must be a whole number from 1.')
dv(hp, 'list', 'G2:I%d' % last, 'Y / N', 'Y = yes, N = no.', formula1='"Y,N"', style='stop', err='Use Y or N.')

# ── Hardware ─────────────────────────────────────────────────────────────────────────────────
hw = wb.create_sheet('Hardware')
wcols = [('Item', 40, ''), ('Qty', 8, ''), ('Unit', 9, ''), ('Notes', 34, '')] + ([] if MSSI else [('Cabinet', 24, '')])
header(hw, wcols)
body(hw, len(wcols), {2: num, 3: ('@', 'center')})
dv(hw, 'decimal', 'B2:B%d' % last, 'Qty', 'How many.', operator='greaterThan', formula1='0')
dv(hw, 'list', 'C2:C%d' % last, 'Unit', 'Pick a unit or type your own.', formula1='"pcs,set,pair,lm,box,roll"')

# ── Summary (computed) ───────────────────────────────────────────────────────────────────────
sm = wb.create_sheet('Summary')
sm.sheet_view.showGridLines = False
sm.column_dimensions['A'].width = 3
sm.column_dimensions['B'].width = 46
sm.column_dimensions['C'].width = 16
sm.cell(row=2, column=2, value='Summary — computed, do not type here').font = Font(bold=True, size=14, color=NAVY)
L = "'Cutting List'!"
R = lambda c: L + '$%s$2:$%s$%d' % (c, c, last)
H = lambda c: "'HPL Lamination'!$%s$2:$%s$%d" % (c, c, last)
lines = [
    ('Cutting list', None, None),
    ('Panel rows', '=COUNTIFS(%s,">0",%s,">0")' % (R('F'), R('G')), '#,##0'),
    ('Pieces', '=SUMIFS(%s,%s,">0",%s,">0")' % (R('E'), R('F'), R('G')), '#,##0'),
    ('Total area (m²)', '=SUM(%s)' % R('M'), '#,##0.000'),
    ('Rows with a size missing', '=SUMPRODUCT(((%s<>"")+(%s<>"")+(%s<>"")>0)*((%s="")+(%s="")>0))' % (R('B'), R('C'), R('E'), R('F'), R('G')), '#,##0'),
    ('Rows with no material', '=COUNTIFS(%s,">0",%s,">0",%s,"")' % (R('F'), R('G'), R('C')), '#,##0'),
    ('HPL lamination', None, None),
    ('Boards to laminate', '=SUM(%s)' % H('F'), '#,##0'),
    ('Hardware', None, None),
    ('Hardware lines', "=COUNTA(Hardware!$A$2:$A$%d)" % last, '#,##0'),
]
rr = 4
for label, f, fmt in lines:
    if f is None:
        c = sm.cell(row=rr, column=2, value=label)
        c.font, c.fill = HEAD_FONT, HEAD_FILL
        sm.cell(row=rr, column=3).fill = HEAD_FILL
    else:
        a = sm.cell(row=rr, column=2, value=label)
        b = sm.cell(row=rr, column=3, value=f)
        a.border = b.border = BORDER
        b.fill = AUTO_FILL
        b.number_format = fmt
        b.alignment = Alignment(horizontal='right')
        if 'missing' in label or 'no material' in label:
            a.font = Font(color='B45309')
    rr += 1

# ── Lists (dropdown sources) ─────────────────────────────────────────────────────────────────
ls = wb.create_sheet('Lists')
for i, (name, width, _) in enumerate([('Part names', 22, ''), ('Services', 40, ''), ('Charged', 12, '')], 1):
    c = ls.cell(row=1, column=i, value=name)
    c.font, c.fill = HEAD_FONT, HEAD_FILL
    ls.column_dimensions[get_column_letter(i)].width = width
for i, p in enumerate(PARTS, 2):
    ls.cell(row=i, column=1, value=p)
for i, (s, ch) in enumerate(SERVICES, 2):
    ls.cell(row=i, column=2, value=s)
    ls.cell(row=i, column=3, value=ch)
ls.sheet_state = 'hidden'

wb.active = 1                     # opens on the Cutting List
wb.calculation = CalcProperties(fullCalcOnLoad=True)
wb.save(OUT)
print(OUT + ' written')
