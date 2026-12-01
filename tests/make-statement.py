# Builds a made-up delivery company statement (a PDF laid out like the real
# ones) from a short description, for the tests:
#
#   python3 tests/make-statement.py spec.json out.pdf
#
# spec.json: {"invoiceNo": "CP1", "date": "28-Nov-26", "from": "26/11/26",
#   "to": "27/11/26", "lines": [{"ref": "FO006", "tracking": "TD1",
#   "day": "26-11-26", "name": "Omar Sample", "phone": "0550000101",
#   "status": "Delivered", "cod": 89, "charges": 18}, …]}
#
# Everything in it is invented: no real customer, number or bank detail.
import json, sys
from reportlab.pdfgen import canvas

spec = json.load(open(sys.argv[1]))
out = canvas.Canvas(sys.argv[2], pagesize=(595, 842))
out.setTitle("Sample statement (made-up data)")

def put(x, y, text, size=8, bold=False, centre=True):
    out.setFont("Helvetica-Bold" if bold else "Helvetica", size)
    (out.drawCentredString if centre else out.drawString)(x, y, str(text))

money = lambda value: "%.2f" % value
lines = spec["lines"]
for line in lines:
    line["settle"] = round(line["cod"] - line["charges"], 2)
net = round(sum(line["settle"] for line in lines), 2)

# The head of the statement.
put(528, 815, "NAME : Turbo Dash", 10)
put(287, 798, "Tax Invoice", 14)
put(22, 759, "Shipper Details", 10, centre=False)
put(513, 759, "Invoice No : " + spec["invoiceNo"], 10)
put(22, 749, "Account No : SH0000", 10, centre=False)
put(537, 747, "Date : " + spec["date"], 10)
put(22, 735, "Name : Fashinto", 10, centre=False)
put(504, 733, "Settlement Period : " + spec["from"] + " to", 10)
put(553, 723, spec["to"], 10)
put(528, 709, "Due Date : " + spec["to"], 10)
put(508, 695, "Settlement Amount : " + money(net), 10)

# The table: each column has its middle, which is how it is read.
middle = {"sr": 30, "ref": 81.5, "date": 124.9, "origin": 160.5, "destination": 199.6, "weight": 245,
          "consignee": 286, "status": 332.7, "cod": 375, "prepaid": 408, "unit": 449.8, "vat": 483.5,
          "charges": 520.6, "settle": 560}
heads = [("sr", "Sr", ""), ("ref", "Ref / Track", "No"), ("date", "Date", ""), ("origin", "Orig", "in"),
         ("destination", "Destina", "tion"), ("weight", "Weight", ""), ("consignee", "Consignee", ""),
         ("status", "Status", ""), ("cod", "COD", ""), ("prepaid", "Pre", "Paid"), ("unit", "Unit", "Price"),
         ("vat", "VAT", ""), ("charges", "Charge", "s"), ("settle", "To", "Settle")]
for key, first, second in heads:
    put(middle[key], 647, first, bold=True)
    if second:
        put(middle[key], 639, second, bold=True)
y = 621
for number, line in enumerate(lines, 1):
    unit = round(line["charges"] / 1.05, 2)
    put(middle["sr"], y, number, bold=True)
    put(middle["ref"], y, line["ref"])
    put(middle["date"], y, line["day"])
    put(middle["origin"], y, "AJM")
    put(middle["destination"], y, "DXB")
    put(middle["weight"], y, 1)
    put(middle["consignee"], y, line["name"])
    put(middle["status"], y, line["status"])
    put(middle["cod"], y, money(line["cod"]))
    put(middle["unit"], y, money(unit))
    put(middle["vat"], y, money(line["charges"] - unit))
    put(middle["charges"], y, money(line["charges"]))
    put(middle["settle"], y, money(line["settle"]))
    put(70.6, y - 8, line["tracking"])
    put(middle["destination"], y - 8, "Dubai")
    put(280, y - 8, line["phone"])
    y -= 26
put(290, y, "Total :", bold=True)
put(middle["cod"], y, money(sum(line["cod"] for line in lines)), bold=True)
put(middle["charges"], y, money(sum(line["charges"] for line in lines)), bold=True)
put(middle["settle"], y, money(net), bold=True)
put(350, y - 40, "Total Shipments:", 10, bold=True)
put(564, y - 40, len(lines), 10, bold=True)
put(340, y - 60, "Net Total:", 13, bold=True)
put(546, y - 60, money(net), 13, bold=True)
put(35, y - 90, "TURBO DASH DELIVERY SERVICES LLC (made-up sample, for tests only)", 9, centre=False)
out.showPage()
out.save()
