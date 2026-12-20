import csv
sizes5=["S","M","L","XL","XXL"]; sizes4=["S","M","L","XL"]
P=[
 ("nike-hoodie","Nike Hoodie","UNNIKHO",59,sizes5,[("Grey","GRE",""),("Off White","BEI",""),("Bottle Green","GRE","-2"),("Black","BLA",""),("Sky Blue","LIG",""),("Navy Blue","BLU","")]),
 ("women-alo-tracksuit","Women Alo Tracksuit","WOALOTR",89,sizes5,[("Maroon","RED",""),("Royal Blue","BLU",""),("Purple","PUR",""),("Yellow","YEL",""),("Black","BLA",""),("Sky Blue","LIG",""),("Pink","PIN",""),("Parrot Green","PAR","")]),
 ("mens-trouser-wideleg","Mens Trouser Wideleg","MEUATRO",59,sizes5,[("Black","BLA",""),("Navy Blue","NAV",""),("Grey","GRE",""),("Off White","OFF","")]),
 ("polo-co-ord-set","Polo Co-Ord Set","POLCOOSET",79,sizes4,[("Black","BLA","")]),
 ("t-shirt-co-ord-set","T-shirt Co-Ord Set","TSHCOOSET",69,sizes4,[("Black","BLA","")]),
]
H=["Handle","Title","Body (HTML)","Vendor","Published","Option1 Name","Option1 Value","Option2 Name","Option2 Value","Variant SKU","Variant Inventory Tracker","Variant Inventory Policy","Variant Fulfillment Service","Variant Price","Variant Requires Shipping","Variant Taxable","Status"]
n=0
with open("fashinto_drafts.csv","w",newline="",encoding="utf-8") as f:
    w=csv.writer(f); w.writerow(H)
    for h,t,pre,price,sizes,colors in P:
        first=True
        for c,code,suf in colors:
            for s in sizes:
                sku=f"{pre}-{code}-{s}{suf}"
                w.writerow([h,t if first else "","", "Fashinto" if first else "","FALSE" if first else "","Size" if first else "",s,"Color" if first else "",c,sku,"shopify","deny","manual",f"{price:.2f}","TRUE","TRUE","draft" if first else ""])
                first=False; n+=1
print(n)
