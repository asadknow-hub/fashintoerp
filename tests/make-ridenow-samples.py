# Builds made-up RideNow files, laid out like the real ones, with no real
# customer or order in them: every name, number and reference is invented.
#
#   python3 tests/make-ridenow-samples.py tests
#
# writes
#   sample-ridenow-statement.xlsx      a "COD Settlement Statement"
#   sample-ridenow-statement-bad.xlsx  the same, but it says more is paid
#                                      than its lines add up to
#   sample-ridenow-shipments.csv       their export of every shipment
import csv, io, sys, zipfile
from xml.sax.saxutils import escape

out = sys.argv[1]

def sheet(rows):
    strings, index = [], {}
    def cell(ref, value):
        if value is None or value == "":
            return ""
        if isinstance(value, (int, float)):
            return '<c r="%s"><v>%s</v></c>' % (ref, value)
        if value not in index:
            index[value] = len(strings)
            strings.append(value)
        return '<c r="%s" t="s"><v>%d</v></c>' % (ref, index[value])
    body = []
    for number, row in rows:
        cells = "".join(cell("%s%d" % ("ABCDEFGHIJK"[i], number), value) for i, value in enumerate(row))
        body.append('<row r="%d">%s</row>' % (number, cells))
    ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    sheet_xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet %s><sheetData>%s</sheetData></worksheet>' % (ns, "".join(body))
    shared = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst %s count="%d" uniqueCount="%d">%s</sst>' % (
        ns, len(strings), len(strings), "".join("<si><t>%s</t></si>" % escape(s) for s in strings))
    return sheet_xml, shared

def workbook(path, rows):
    sheet_xml, shared = sheet(rows)
    rel = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"'
    office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>')
        z.writestr("_rels/.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships %s><Relationship Id="rId1" Type="%s/officeDocument" Target="xl/workbook.xml"/></Relationships>' % (rel, office))
        z.writestr("xl/workbook.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="%s"><sheets><sheet sheetId="1" name="Settlement" r:id="rId1"/></sheets></workbook>' % office)
        z.writestr("xl/_rels/workbook.xml.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships %s><Relationship Id="rId1" Type="%s/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="%s/sharedStrings" Target="sharedStrings.xml"/></Relationships>' % (rel, office, office))
        z.writestr("xl/worksheets/sheet1.xml", sheet_xml)
        z.writestr("xl/sharedStrings.xml", shared)

# (Seller ref, COD, their charge.) What each is for is in tests/e2e-ridenow.js.
settled = [("FO98101", 169, 15), ("FO98102", 99, 15), ("FO98103", 89, 15), ("FO98104", 0, 15), ("FO98199", 50, 15)]

def statement(path, ref, paid=None):
    rows = [
        (1, ["COD Settlement Statement"]),
        (2, ["Settlement Ref: " + ref]),
        (3, ["Customer: Sample Shop (0SAMPLE)"]),
        (4, ["Billing period: 09/12/2026 – 09/12/2026"]),
        (7, ["No.", "Shipment No", "Seller Ref No", "City", "Area", "Shipment Charge (AED)", "VAT %", "VAT Amount (AED)",
             "COD Amount (AED)", "Payable Amount (AED)", "Total (AED)"]),
    ]
    for i, (order, cod, charge) in enumerate(settled):
        rows.append((8 + i, [i + 1, "RN0000000%d-000%d" % (i + 1, i + 1), order, "Abu Dhabi", "", charge, 0, 0, cod, cod - charge, charge]))
    at = 8 + len(settled)
    cod = sum(line[1] for line in settled)
    charges = sum(line[2] for line in settled)
    rows.append((at, ["", "", "TOTAL", "", "", charges, "", 0, cod, cod - charges, charges]))
    rows.append((at + 2, ["", "", "COD collected", "", "", "", "", "", "", "", cod]))
    rows.append((at + 3, ["", "", "Delivery fees deducted", "", "", "", "", "", "", "", -charges]))
    rows.append((at + 4, ["", "", "Net paid to merchant", "", "", "", "", "", "", "", cod - charges if paid is None else paid]))
    workbook(path, rows)

statement(out + "/sample-ridenow-statement.xlsx", "MPO-SAMPLE01")
statement(out + "/sample-ridenow-statement-bad.xlsx", "MPO-SAMPLE02", paid=400)

head = ["Date", "Tracking", "Seller ref", "Recipient", "Phone", "Second phone", "City", "Address", "Map URL", "Map latitude",
        "Map longitude", "COD", "COD status", "Shipping fee", "Driver collects shipping", "Driver cash expected", "Payable",
        "Delivered date", "Returned date", "POD link", "Reconciliation reference", "Status", "Failure reason", "Driver",
        "Warehouse", "Service"]
# (Seller ref, status, COD, why it failed, the day it was delivered, their warehouse.)
shipments = [
    ("FO98111", "CREATED", 99, "", "", ""),
    ("FO98112", "OUT_FOR_DELIVERY", 139, "", "", "AUH-Sample"),
    # (the same order booked twice: nobody collects this one)
    ("FO98112", "CREATED", 139, "", "", ""),
    ("FO98113", "DELIVERED", 159, "", "12/12/2026, 14:05:11", "AUH-Sample"),
    ("FO98114", "FAILED", 99, "No answer", "", "AUH-Sample"),
    # (the customer cancelled at the door: they still hold the parcel)
    ("FO98115", "RECEIVED", 99, "Customer cancelled the order", "", "AUH-Sample"),
    ("FO98116", "CANCELLED", 69, "", "", "AUH-Sample"),
    ("FO98198", "AT_WAREHOUSE", 99, "", "", "AUH-Sample"),
]
text = io.StringIO()
write = csv.writer(text, quoting=csv.QUOTE_ALL, lineterminator="\n")
write.writerow(head)
for i, (order, status, cod, why, delivered, warehouse) in enumerate(shipments):
    write.writerow(["13/12/2026", "RN9000000%d-100%d" % (i + 1, i + 1), order, "Sample Person %d, Jr" % (i + 1), "+971500000%03d" % i, "",
                    "Abu Dhabi", 'Villa %d, "Sample" Street' % (i + 1), "", "", "", "%.2f" % cod, "PENDING", "15.00", "No", "%.2f" % cod,
                    "%.2f" % (cod - 15), delivered, "", "", "", status, why, "Sample Driver" if warehouse else "", warehouse, "STANDARD"])
text.write("\n")
for line in [("Export summary", ""), ("Rows exported", str(len(shipments))), ("Raw COD total (all rows)", "%.2f" % sum(s[2] for s in shipments))]:
    write.writerow(line)
open(out + "/sample-ridenow-shipments.csv", "w", encoding="utf-8-sig", newline="").write(text.getvalue())
