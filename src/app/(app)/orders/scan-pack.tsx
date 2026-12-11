"use client";

import { ScanBarcode } from "lucide-react";
import { useState } from "react";
import { Modal } from "@/components/modal";
import { Scanner } from "@/components/scanner";
import { scanCannotPack, scanPack } from "./scan-actions";

// "Scan to pack" on the Order Board: each parcel's airway bill is scanned
// once it is packed, and its order is marked as packed. "This can't be
// packed" turns the pop-up red: what is scanned then goes on hold for
// packing instead, until "Back to packing" is pressed.
export function ScanPack() {
  const [open, setOpen] = useState(false);
  const [cannot, setCannot] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setCannot(false);
          setOpen(true);
        }}
        className="btn-secondary shrink-0 whitespace-nowrap"
        data-scan-pack
      >
        <ScanBarcode className="size-4" />
        Scan to pack
      </button>
      {open && (
        <Modal
          title="Scan to pack"
          subtitle="Scan the barcode of each parcel's AWB once it is packed: its order is marked as packed."
          onClose={() => setOpen(false)}
        >
          <Scanner
            onScan={cannot ? scanCannotPack : scanPack}
            doneWord="packed"
            other={{
              on: cannot,
              set: setCannot,
              label: "This can't be packed",
              back: "Back to packing",
              title: "CAN'T BE PACKED: what you scan now goes on hold for packing.",
              hint: "Scan the AWB that can't be packed",
              doneWord: "on hold",
            }}
          />
        </Modal>
      )}
    </>
  );
}
