"use client";

import { ScanBarcode } from "lucide-react";
import { useState } from "react";
import { Modal } from "@/components/modal";
import { Scanner } from "@/components/scanner";
import { scanPack } from "./scan-actions";

// "Scan to pack" on the Order Board: each parcel's airway bill is scanned
// once it is packed, and its order is marked as packed.
export function ScanPack() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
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
          <Scanner onScan={scanPack} doneWord="packed" />
        </Modal>
      )}
    </>
  );
}
