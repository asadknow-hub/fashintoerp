# Builds a made-up courier statement laid out like a real one, with no real
# customer in it: every name, phone number and bank detail is invented.
import json, re, sys
from reportlab.pdfgen import canvas

pages = json.load(open(sys.argv[1]))
names = {
    "SHAHAB": "OMAR", "UDDIN": "SAMPLE", "Riza": "Lina", "Ali Patel": "Sam Tester", "Muhammed": "Adel",
    "Rizwan": "Demo", "Nasarudhee": "Exampleperso", "n": "n", "Shekeer": "Karim", "Thomas": "Jonas",
    "Emad": "Fadi", "Adam": "Noah", "Aseeb": "Basil", "thadathi": "sampleton", "Navdeep": "Rohan",
    "singh": "demo", "Umer khan": "Zed tester", "Sherman": "Harper", "Genalyn": "Marla",
    "Llaneta": "Sampleza", "Thoufeeq": "Tariq",
}
phones = {}
out = canvas.Canvas(sys.argv[2], pagesize=(595, 842))
out.setTitle("Sample statement (made-up data)")
left = 0
for index, page in enumerate(pages):
    for piece in page["pieces"]:
        text, x, y, w = piece["text"].strip(), piece["x"], piece["y"], piece["w"]
        in_table = index == 0 and 160 < y < 630
        if in_table and 250 < x + w / 2 < 310:
            if re.fullmatch(r"\+?\d{7,15}", text):
                text = phones.setdefault(text, "05500001%02d" % (len(phones) + 1))
            else:
                text = names[text]
        elif text.startswith("Created By"):
            text = "Created By:ACCOUNTS"
        elif text.startswith("Account No : "):
            text = "Account No : SH0000"
        elif text.startswith("Account No: "):
            text = "Account No: 0000000000000"
        elif text.startswith("IBAN"):
            text = "IBAN: AE00 0000 0000 0000 0000 000"
        elif text.startswith("Bank Name"):
            text = "Bank Name: SAMPLE BANK"
        elif text.startswith("Bank Address"):
            text = "Bank Address: Sample Branch"
        text = text.replace("“", '"').replace("’", "'")
        bold = piece["font"].endswith("f4")
        out.setFont("Helvetica-Bold" if bold else "Helvetica", piece["size"])
        # Set about the same middle as the real one: columns are read by it.
        out.drawCentredString(x + w / 2, y, text)
    out.showPage()
out.save()
print(len(phones), "phones replaced")
