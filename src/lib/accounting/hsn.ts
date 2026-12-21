/**
 * Indian HSN code <-> GST rate lookup and automatic product HSN assignment.
 * Used when creating stock items (auto-assigns HSN + fixed GST rate when not stated)
 * and when pricing sales/purchases (reuses the item's saved fixed GST rate).
 */

export const VALID_GST_SLABS = [0, 0.25, 3, 5, 12, 18, 28] as const;

export type HsnSuggestion = {
  hsn: string;
  gstRate: number;
  description: string;
};

/** Exact 4-digit (and common 6/8-digit) Indian HSN code to standard GST % mapping. */
export const HSN_GST_TABLE: Record<string, { gstRate: number; description: string }> = {
  // Food, grains, bakery, groceries
  "0401": { gstRate: 0, description: "Fresh milk & cream" },
  "0402": { gstRate: 5, description: "Milk powder / condensed milk" },
  "0405": { gstRate: 12, description: "Butter & ghee" },
  "0406": { gstRate: 12, description: "Cheese & paneer (branded)" },
  "0713": { gstRate: 0, description: "Pulses / dal (unbranded)" },
  "0901": { gstRate: 5, description: "Coffee" },
  "0902": { gstRate: 5, description: "Tea" },
  "0910": { gstRate: 5, description: "Spices / masala" },
  "1001": { gstRate: 0, description: "Wheat" },
  "1006": { gstRate: 5, description: "Rice (packaged)" },
  "1101": { gstRate: 5, description: "Wheat flour / atta / maida" },
  "1507": { gstRate: 5, description: "Edible cooking oil" },
  "1511": { gstRate: 5, description: "Palm oil" },
  "1512": { gstRate: 5, description: "Sunflower / edible oil" },
  "1701": { gstRate: 5, description: "Sugar" },
  "1806": { gstRate: 18, description: "Chocolate & cocoa preparations" },
  "1905": { gstRate: 18, description: "Cakes, pastries & bakery products" },
  "2009": { gstRate: 12, description: "Fruit juices" },
  "2106": { gstRate: 18, description: "Food preparations / namkeen / sweets" },
  "2201": { gstRate: 18, description: "Packaged drinking water" },
  "2202": { gstRate: 28, description: "Aerated soft drinks / cold drinks" },

  // Construction, hardware, cement, steel, paint
  "2505": { gstRate: 5, description: "Sand" },
  "2517": { gstRate: 5, description: "Gravel / crushed stone / gitti" },
  "2523": { gstRate: 28, description: "Cement" },
  "3208": { gstRate: 18, description: "Paints & varnishes" },
  "3209": { gstRate: 18, description: "Water-based paints / emulsion" },
  "3214": { gstRate: 18, description: "Wall putty / sealants" },
  "3917": { gstRate: 18, description: "PVC pipes & fittings" },
  "6810": { gstRate: 18, description: "Cement blocks / concrete tiles" },
  "6901": { gstRate: 12, description: "Bricks" },
  "6907": { gstRate: 18, description: "Ceramic & vitrified tiles" },
  "7213": { gstRate: 18, description: "Steel rods / wire rods" },
  "7214": { gstRate: 18, description: "TMT bars / iron & steel bars" },
  "7308": { gstRate: 18, description: "Steel structures / gates / grills" },
  "7318": { gstRate: 18, description: "Screws, bolts & nuts" },
  "8301": { gstRate: 18, description: "Locks & padlocks" },
  "8302": { gstRate: 18, description: "Door hinges & hardware fittings" },

  // Packaging, plastics, paper, stationery, household
  "3304": { gstRate: 18, description: "Cosmetics & skincare" },
  "3305": { gstRate: 18, description: "Hair oil & shampoo" },
  "3401": { gstRate: 18, description: "Soap & handwash" },
  "3402": { gstRate: 18, description: "Detergent & cleaning powder" },
  "3923": { gstRate: 18, description: "Plastic boxes, bottles, containers & punnets" },
  "3924": { gstRate: 18, description: "Plastic household & kitchenware" },
  "4819": { gstRate: 18, description: "Carton boxes & paper packaging" },
  "4820": { gstRate: 12, description: "Notebooks, registers & diaries" },
  "4821": { gstRate: 12, description: "Paper labels, stickers & thermal rolls" },
  "4901": { gstRate: 0, description: "Printed books" },
  "6911": { gstRate: 12, description: "Ceramic tableware / porcelain mugs" },
  "6912": { gstRate: 12, description: "Ceramic mugs, cups & kitchenware" },
  "7013": { gstRate: 18, description: "Glassware / glass bottles" },
  "7323": { gstRate: 12, description: "Stainless steel utensils & kitchenware" },
  "9608": { gstRate: 18, description: "Pens & markers" },

  // Textiles, garments, footwear
  "5208": { gstRate: 5, description: "Cotton fabric" },
  "6109": { gstRate: 5, description: "T-shirts & vests" },
  "6203": { gstRate: 12, description: "Men's suits, trousers & jackets" },
  "6204": { gstRate: 12, description: "Women's garments / kurtis" },
  "6205": { gstRate: 12, description: "Shirts" },
  "6302": { gstRate: 5, description: "Bed sheets & towels" },
  "6402": { gstRate: 12, description: "Footwear / shoes / sandals" },

  // Electronics, IT, appliances, electricals
  "8414": { gstRate: 18, description: "Fans, blowers & pumps" },
  "8415": { gstRate: 28, description: "Air conditioners (AC)" },
  "8418": { gstRate: 18, description: "Refrigerators & freezers" },
  "8443": { gstRate: 18, description: "Printers, scanners & toners" },
  "8450": { gstRate: 18, description: "Washing machines" },
  "8471": { gstRate: 18, description: "Computers, laptops & tablets" },
  "8504": { gstRate: 18, description: "Chargers, adapters, UPS & inverters" },
  "8507": { gstRate: 28, description: "Batteries (lead-acid / inverter)" },
  "8516": { gstRate: 18, description: "Electric heaters, geysers, irons & kettles" },
  "8517": { gstRate: 18, description: "Mobile phones, smartphones & routers" },
  "8518": { gstRate: 18, description: "Speakers, headphones & earbuds" },
  "8525": { gstRate: 18, description: "CCTV cameras & webcams" },
  "8528": { gstRate: 18, description: "Monitors & LED TVs" },
  "8536": { gstRate: 18, description: "Electrical switches, sockets & MCBs" },
  "8539": { gstRate: 12, description: "LED bulbs & tube lights" },
  "8544": { gstRate: 18, description: "Electrical wires & cables" },

  // Furniture, vehicles, pharma, jewellery
  "3004": { gstRate: 12, description: "Medicines & pharmaceuticals" },
  "4011": { gstRate: 28, description: "Tyres" },
  "7113": { gstRate: 3, description: "Gold & silver jewellery" },
  "8708": { gstRate: 28, description: "Auto / vehicle spare parts" },
  "9401": { gstRate: 18, description: "Chairs & seating furniture" },
  "9403": { gstRate: 18, description: "Tables, desks, almirahs & furniture" },
  "9404": { gstRate: 18, description: "Mattresses & pillows" },
  "9405": { gstRate: 18, description: "Lamps & lighting fixtures" },
};

/** Product keyword -> HSN code rules (ordered most specific first). */
const PRODUCT_HSN_RULES: Array<{ pattern: RegExp; hsn: string }> = [
  // Bakery / cakes / food
  { pattern: /\b(cake|pastry|pastries|cupcake|brownie|biscuit|cookie|bakery|rusk|muffin)\b/i, hsn: "1905" },
  { pattern: /\b(chocolate|cocoa)\b/i, hsn: "1806" },
  { pattern: /\b(namkeen|mithai|sweet|sweets|chips|snack)\b/i, hsn: "2106" },
  { pattern: /\b(cold drink|soft drink|coke|pepsi|soda|aerated)\b/i, hsn: "2202" },
  { pattern: /\b(juice|mango drink)\b/i, hsn: "2009" },
  { pattern: /\b(mineral water|drinking water|water bottle)\b/i, hsn: "2201" },
  { pattern: /\b(rice|chawal|basmati)\b/i, hsn: "1006" },
  { pattern: /\b(atta|maida|flour|besan)\b/i, hsn: "1101" },
  { pattern: /\b(dal|daal|pulses|chana|moong|toor|arhar|masoor|urad)\b/i, hsn: "0713" },
  { pattern: /\b(sugar|chini|cheeni)\b/i, hsn: "1701" },
  { pattern: /\b(tea|chai|chai patti)\b/i, hsn: "0902" },
  { pattern: /\b(coffee)\b/i, hsn: "0901" },
  { pattern: /\b(masala|spice|haldi|mirch|jeera|dhania)\b/i, hsn: "0910" },
  { pattern: /\b(cooking oil|mustard oil|sunflower oil|refined oil|sarson|tel)\b/i, hsn: "1512" },
  { pattern: /\b(ghee|butter)\b/i, hsn: "0405" },
  { pattern: /\b(paneer|cheese)\b/i, hsn: "0406" },
  { pattern: /\b(milk|doodh)\b/i, hsn: "0401" },

  // Electronics & IT
  { pattern: /\b(laptop|macbook|computer|desktop|pc|ipad|tablet|thinkpad|chromebook)\b/i, hsn: "8471" },
  { pattern: /\b(iphone|smartphone|mobile|phone|samsung galaxy|oneplus|redmi|realme|vivo|oppo|router|wifi)\b/i, hsn: "8517" },
  { pattern: /\b(printer|scanner|toner|cartridge)\b/i, hsn: "8443" },
  { pattern: /\b(monitor|led tv|smart tv|television|tv)\b/i, hsn: "8528" },
  { pattern: /\b(air conditioner|split ac|window ac|\bac\b)\b/i, hsn: "8415" },
  { pattern: /\b(fridge|refrigerator|freezer)\b/i, hsn: "8418" },
  { pattern: /\b(washing machine)\b/i, hsn: "8450" },
  { pattern: /\b(fan|ceiling fan|exhaust fan|cooler|pump|motor)\b/i, hsn: "8414" },
  { pattern: /\b(charger|adapter|ups|inverter|power bank)\b/i, hsn: "8504" },
  { pattern: /\b(battery|batteries)\b/i, hsn: "8507" },
  { pattern: /\b(speaker|headphone|earphone|earbud|airpod|mic|microphone)\b/i, hsn: "8518" },
  { pattern: /\b(cctv|camera|webcam)\b/i, hsn: "8525" },
  { pattern: /\b(geyser|heater|kettle|iron|mixer|grinder|induction)\b/i, hsn: "8516" },
  { pattern: /\b(led bulb|bulb|tube light|tubelight)\b/i, hsn: "8539" },
  { pattern: /\b(switch|socket|mcb|board|regulator)\b/i, hsn: "8536" },
  { pattern: /\b(wire|cable)\b/i, hsn: "8544" },

  // Furniture
  { pattern: /\b(chair|chairs|kursi|stool|sofa|recliner)\b/i, hsn: "9401" },
  { pattern: /\b(table|tables|desk|almirah|cupboard|wardrobe|cabinet|shelf|rack|bed|furniture)\b/i, hsn: "9403" },
  { pattern: /\b(mattress|gadda|pillow|takiya)\b/i, hsn: "9404" },

  // Construction & hardware
  { pattern: /\b(cement|opc|ppc|ultratech|ambuja|acc)\b/i, hsn: "2523" },
  { pattern: /\b(tmt|sariya|saria|steel bar|iron rod|rebar)\b/i, hsn: "7214" },
  { pattern: /\b(paint|emulsion|enamel|primer|varnish)\b/i, hsn: "3209" },
  { pattern: /\b(putty|wall putty|sealant)\b/i, hsn: "3214" },
  { pattern: /\b(pvc pipe|pipe|cpvc|upvc|fitting)\b/i, hsn: "3917" },
  { pattern: /\b(tile|tiles|vitrified)\b/i, hsn: "6907" },
  { pattern: /\b(brick|bricks|eent|int)\b/i, hsn: "6901" },
  { pattern: /\b(sand|ret|reti|balu)\b/i, hsn: "2505" },
  { pattern: /\b(gitti|gravel|aggregate|stone)\b/i, hsn: "2517" },
  { pattern: /\b(screw|bolt|nut|nail|keel)\b/i, hsn: "7318" },
  { pattern: /\b(lock|tala|padlock)\b/i, hsn: "8301" },

  // Packaging, labels, mugs, bottles, household
  { pattern: /\b(thermal label|label|labels|sticker|barcode roll|paper roll)\b/i, hsn: "4821" },
  { pattern: /\b(punnet|plastic box|container|bottle|jar|polybag|pouch|plastic)\b/i, hsn: "3923" },
  { pattern: /\b(carton|corrugated box|cardboard box|paper box)\b/i, hsn: "4819" },
  { pattern: /\b(mug|mugs|cup|cups|ceramic|crockery)\b/i, hsn: "6912" },
  { pattern: /\b(notebook|register|diary|copy)\b/i, hsn: "4820" },
  { pattern: /\b(pen|marker|pencil)\b/i, hsn: "9608" },
  { pattern: /\b(soap|sabun|handwash)\b/i, hsn: "3401" },
  { pattern: /\b(detergent|surf|washing powder)\b/i, hsn: "3402" },
  { pattern: /\b(shampoo|hair oil)\b/i, hsn: "3305" },
  { pattern: /\b(utensil|bartan|steel plate|cooker|pan|kadhai)\b/i, hsn: "7323" },

  // Apparel, footwear, pharma, auto
  { pattern: /\b(t-shirt|tshirt|vest|baniyan)\b/i, hsn: "6109" },
  { pattern: /\b(shirt|kurta)\b/i, hsn: "6205" },
  { pattern: /\b(jeans|trouser|pant|jacket|suit)\b/i, hsn: "6203" },
  { pattern: /\b(saree|kurti|dress|lehenga)\b/i, hsn: "6204" },
  { pattern: /\b(shoe|shoes|sandal|slipper|chappal|footwear)\b/i, hsn: "6402" },
  { pattern: /\b(medicine|tablet|capsule|syrup|pharma)\b/i, hsn: "3004" },
  { pattern: /\b(tyre|tire)\b/i, hsn: "4011" },
  { pattern: /\b(gold|silver|jewellery|jewelry|ring|necklace)\b/i, hsn: "7113" },
];

export function normalizeHsn(raw: string | null | undefined): string {
  if (!raw) return "";
  const digits = String(raw).replace(/\D/g, "");
  if (digits.length < 4 || digits.length > 8) return "";
  return digits;
}

export function isValidGstSlab(rate: number | null | undefined): boolean {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return false;
  return (VALID_GST_SLABS as readonly number[]).some((s) => Math.abs(s - rate) < 0.01);
}

/** Looks up the standard Indian GST % for a 4/6/8-digit HSN code. */
export function gstRateForHsn(hsn: string | null | undefined): number | null {
  const code = normalizeHsn(hsn);
  if (!code) return null;
  if (HSN_GST_TABLE[code]) return HSN_GST_TABLE[code]!.gstRate;
  const h4 = code.slice(0, 4);
  if (HSN_GST_TABLE[h4]) return HSN_GST_TABLE[h4]!.gstRate;
  return null;
}

/** Suggests an Indian HSN code + fixed GST % from a product name / model / category. */
export function suggestHsnForProduct(name: string, modelName?: string, category?: string): HsnSuggestion | null {
  const text = [name, modelName, category].filter(Boolean).join(" ").trim();
  if (!text) return null;
  for (const rule of PRODUCT_HSN_RULES) {
    if (rule.pattern.test(text)) {
      const entry = HSN_GST_TABLE[rule.hsn];
      if (entry) return { hsn: rule.hsn, gstRate: entry.gstRate, description: entry.description };
    }
  }
  return null;
}

/**
 * Resolves the final HSN code and fixed GST % for a stock item:
 * 1. Explicit user/model HSN wins -> derives GST from HSN table if GST not explicitly set.
 * 2. Otherwise auto-assigns HSN + fixed GST from product name/model via Indian HSN table.
 * 3. Preserves explicit valid user GST override.
 */
export function resolveItemHsnAndGst(input: {
  name: string;
  modelName?: string;
  category?: string;
  hsn?: string | null;
  gstRate?: number | null;
  existingHsn?: string | null;
  existingGstRate?: number | null;
}): { hsn: string; gstRate: number | null; autoAssigned: boolean } {
  const explicitHsn = normalizeHsn(input.hsn);
  const existingHsn = normalizeHsn(input.existingHsn);
  const explicitGst = input.gstRate !== undefined && input.gstRate !== null && isValidGstSlab(input.gstRate) ? input.gstRate : null;
  const existingGst = input.existingGstRate !== undefined && input.existingGstRate !== null && isValidGstSlab(input.existingGstRate) ? input.existingGstRate : null;

  if (explicitHsn) {
    const derived = gstRateForHsn(explicitHsn);
    return {
      hsn: explicitHsn,
      gstRate: explicitGst ?? derived ?? existingGst,
      autoAssigned: false,
    };
  }

  if (existingHsn) {
    const derived = gstRateForHsn(existingHsn);
    return {
      hsn: existingHsn,
      gstRate: explicitGst ?? existingGst ?? derived,
      autoAssigned: false,
    };
  }

  const suggested = suggestHsnForProduct(input.name, input.modelName, input.category);
  if (suggested) {
    return {
      hsn: suggested.hsn,
      gstRate: explicitGst ?? suggested.gstRate,
      autoAssigned: true,
    };
  }

  return {
    hsn: "",
    gstRate: explicitGst ?? existingGst,
    autoAssigned: false,
  };
}
