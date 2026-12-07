# Research: additional Tyco and Mattel HO track pieces

Status: **incomplete, started 6 Dec 2026.** Search summaries only; the primary
sources could not be read. Everything here is a lead to confirm, not a fact to build on.

## Question

Do Tyco or Mattel product documents show track components we could add to the
default inventory (`js/catalog.js`)? (Mattel owned Tyco from 1997, so later
Tyco-branded track appears under Mattel.)

## What we have today

Terminal 9"; straights 15", 9", 6", 3"; curves 6" radius 1/4, 9" radius 1/4,
9" radius 1/8, 12" radius 1/8, 15" radius 1/8; crossovers 90° and 45° (9").

## Method and limits

- Web searches (standard and extended) for Tyco and Mattel piece lists.
- Three page fetches were attempted and **all failed with DNS errors**, because
  the hosts are outside the session's allowed network domains:
  - `www.slotcarillustrated.com`: forum thread "List of Tyco Track Pieces?"
  - `service.mattel.com`: instruction sheet for a Tyco 440-X2 Lamborghini set
  - `www.hoslotcarracing.net`: HO track sections reference
  - `cellphone.manualsonline.com`: Tyco 6693 manual listing (also blocked)
- No official Tyco or Mattel track catalogue was found online. A 1973-74 Tyco
  dealer catalogue exists on the Internet Archive, but its extracted text was too
  garbled to read.

## Findings

Confidence: **S** = seen in more than one search summary, **L** = a single
summary or listing, **?** = unclear.

### Already in the app, and consistent with the sources

| Piece | Evidence | Conf. |
|---|---|---|
| 15", 9" and 6" straights | forum list; Mattel 440-X2 sheet | S |
| 3" straight | appeared only in a Harry Potter set | L |
| 9" 1/4 curve (B5831) | seller listings; forum | S |
| 9" and 12" 1/8 curves (B5846, B5844) | seller listings; forum | S |
| 6" 1/4 curve | forum summary | L |
| 9" crossover; "collision crossing" (B5896) | forum; seller listing | L |
| Mattel "22.5 cm 90° curve 2-pack" (37594) | about 8.9", so it is the 9" 1/4 curve, not a new piece | L |
| 15" straight, B-5838T | seller listing | L |

### Candidate additions

| Piece | Evidence | Notes for the app | Conf. |
|---|---|---|---|
| **9" lane changer**, B5830T | layout listing: "2 pcs 9" lanechangers" | Same geometry as a 9" straight, but the lanes swap sides, so lane-length figures change. | L |
| **9" banked curves** (1/8) | forum list "1/8 Banked Curves: 9""; a parts site sells a "9" banked turn set" | Same plan geometry as the flat 1/8 curve. Needs a banked flag and a 3D tilt. Keep it out of bridge ramps. | L |
| **9" lap counter** | forum list "Terminals and Lap Counters: 9"" | A 9" straight with a sensor. Decide whether a layout may or must have one. | L |
| **15" "squeeze"** | forum list "Squeeze: 15"" | Unknown behaviour. Do not add until confirmed. | ? |
| **Chicane and obstacle pieces** (9" chicane, 15" obstacle) | Life-Like and AFX listings, not Tyco | Probably a separate "compatible brands" list. | L |

### Not found or unresolved

- **Hairpin curve:** no source.
- **15" and 18" radius curves:** no Tyco slot-track source. Our default inventory
  includes a 15" radius 1/8 curve, which should be checked against a real source.
- **Tyco 6693 parts listing** mentioning supports "No. 4" and "No. 5" and a
  "straight crossover track": unknown product; the page was blocked.
- **Rerailer pieces** (for example Tyco 25671, an 18" radius rerailer terminal):
  these are model-train track, not slot cars.
- **Mattel 440-X2 sheet** mentions straights in several lengths, "transitions"
  and "cradles". Cradles and transitions relate to the cars, so they are not
  track pieces.

## Sources

- [List of Tyco Track Pieces?, Slot Car Illustrated forum](https://www.slotcarillustrated.com/forum/scale-racing/ho-scale-slot-cars/75565-list-of-tyco-track-pieces) (about 13 years old, per the summary)
- [Tyco Hot Wheels Racing 22.5 cm 90° curve 2-pack (37594)](https://www.ebay.com/itm/114439998881)
- [Tyco 15" straight track, B-5838T](https://www.ebay.com/itm/156901881766)
- [Mattel instruction sheet, Tyco 440-X2 Lamborghini set](https://service.mattel.com//instruction_sheets/36248%20Lamborghini%20front.pdf)
- [Tyco 6693 manual listing](https://cellphone.manualsonline.com/manuals/mfg/tyco/6693.html?p=1)
- [Life-Like HO lot: obstacle, lap counter and chicane](https://www.ebay.com/itm/156799934036)
- [AFX chicane track set (AFX70617)](https://motionrc.com/products/afx-chicane-track-afx70617)
- [Tyco 1973-74 dealer catalogue, Internet Archive](https://ia804505.us.archive.org/16/items/1973-74-dealer-catalog/1973-74_Dealer_Catalog_text.pdf) (OCR unreadable)
- [HO track sections reference](https://www.hoslotcarracing.net/Track.php) (not read)

## To pick this up again

1. **Get the primary sources.** Either allow `www.slotcarillustrated.com`,
   `service.mattel.com`, `www.hoslotcarracing.net` and
   `cellphone.manualsonline.com` in the environment's network settings, or paste the
   forum thread and a Mattel parts list into the chat. A physical Tyco set's
   box or instruction sheet would also settle the unclear items.
2. **Confirm the open items:** what the "squeeze" does, whether a 12" 1/4 or
   15"/18" radius Tyco curve exists, and what the 6693 supports are.
3. **Add the confirmed pieces to `js/catalog.js`, in this order:**
   1. Lane changer, a straight variant that swaps lanes (changes `laneLength` and
      the lane readout).
   2. Banked 1/8 curves (flag plus 3D tilt; excluded from bridge ramps).
   3. Lap counter (a straight variant, perhaps limited to one per layout).
   Update the generator move set, the parts list and the 3D view for each.
4. **Decide** whether Life-Like and AFX pieces (chicane, obstacle) get their own
   inventory group.
