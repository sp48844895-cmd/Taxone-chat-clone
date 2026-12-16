/** Income and expense categories. The defaults are built in; a customer can add their own. */

export type MoneyType = "INCOME" | "EXPENSE";
export type MoneyMode = "Cash" | "UPI" | "Bank";

export const MONEY_MODES: MoneyMode[] = ["Cash", "UPI", "Bank"];

/** Any mode, including old ones such as Card, as one of the three modes. */
export function normalizeMode(mode: unknown): MoneyMode {
  const value = typeof mode === "string" ? mode.trim().toLowerCase() : "";
  if (value === "upi") return "UPI";
  if (value === "cash" || value === "") return "Cash";
  return "Bank";
}

export const OTHER: Record<MoneyType, string> = { INCOME: "Other Income", EXPENSE: "Other Expense" };

type Rule = { name: string; words: RegExp };

const EXPENSE_RULES: Rule[] = [
  { name: "Fuel", words: /\b(petrol|diesel|fuel|cng|pump)\b/ },
  { name: "Rent", words: /\b(rent|kiraya|kiraaya|kiraye|bhada|bhaada)\b/ },
  { name: "Salary & Wages", words: /\b(salary|salaries|wages?|mazdoori|majdoori|mazduri|labour|labor|staff|tankhwah|tankha|pagaar|pagar)\b/ },
  { name: "Electricity & Utilities", words: /\b(electricity|bijli|light bill|water bill|pani bill|paani bill|gas cylinder|cylinder|lpg|utility|utilities)\b/ },
  { name: "Phone & Internet", words: /\b(recharge|mobile bill|phone bill|internet|wifi|wi-fi|broadband|jio|airtel|vodafone|vi bill|dth)\b/ },
  { name: "Food & Tea", words: /\b(chai|tea|coffee|nashta|naashta|khana|khaana|lunch|dinner|breakfast|snacks?|food|swiggy|zomato|restaurant|samosa|biscuit|paani|water bottle)\b/ },
  { name: "Travel", words: /\b(travel|auto|taxi|cab|uber|ola|rapido|bus|train|ticket|flight|toll|parking|yatra)\b/ },
  { name: "Transport & Freight", words: /\b(transport|freight|courier|delivery|loading|unloading|tempo|truck|gaadi bhada|porter|shipping)\b/ },
  { name: "Office Supplies", words: /\b(stationery|stationary|printer|paper|pen|xerox|printing|print|office|cartridge|toner)\b/ },
  { name: "Repairs & Maintenance", words: /\b(repair|repairs|maintenance|servicing|service charge|mechanic|plumber|electrician|marammat|mistri|safai|cleaning)\b/ },
  { name: "Stock & Raw Material", words: /\b(stock|raw material|saman|samaan|maal)\b/ },
  { name: "Bank Charges & EMI", words: /\b(bank charges?|emi|loan|interest paid|byaj diya|processing fee|charges)\b/ },
  { name: "Taxes & Fees", words: /\b(tax|taxes|gst paid|license|licence|challan|fine|penalty|stamp|registration fee|municipal)\b/ },
  { name: "Marketing", words: /\b(ads?|advertisement|advertising|marketing|promotion|pamphlet|banner|hoarding|boost)\b/ },
  { name: "Medical", words: /\b(doctor|medicine|medicines|dawai|dawa|dawaai|hospital|medical|clinic|pharmacy|chemist)\b/ },
  { name: "Household", words: /\b(grocery|groceries|ration|sabzi|sabji|vegetables?|milk|doodh|ghar ka|household|kirana)\b/ },
  { name: "Education", words: /\b(school fees?|tuition|coaching|college fees?|books|course)\b/ },
  { name: "Insurance", words: /\b(insurance|premium|lic|policy)\b/ },
];

const INCOME_RULES: Rule[] = [
  { name: "Salary", words: /\b(salary|tankhwah|tankha|pagaar|pagar|stipend)\b/ },
  { name: "Sales", words: /\b(sold|sale|sales|becha|bechi|bikri|goods)\b/ },
  { name: "Services & Fees", words: /\b(fees?|consulting|consultancy|service|services|freelance|project|professional|tuition|commission work)\b/ },
  { name: "Rent Received", words: /\b(rent|kiraya|kiraaya|kiraye|bhada)\b/ },
  { name: "Interest", words: /\b(interest|byaj|byaaj|fd|dividend)\b/ },
  { name: "Commission", words: /\b(commission|dalali|brokerage|incentive|bonus)\b/ },
  { name: "Refund & Cashback", words: /\b(refund|cashback|cash back|return|wapas|vapas)\b/ },
  { name: "Gift", words: /\b(gift|shagun|tohfa)\b/ },
];

export const DEFAULT_CATEGORIES: Record<MoneyType, string[]> = {
  EXPENSE: [...EXPENSE_RULES.map((rule) => rule.name), OTHER.EXPENSE],
  INCOME: [...INCOME_RULES.map((rule) => rule.name), OTHER.INCOME],
};

/** Categories that only make sense one way: interest received, fuel spent and so on. */
const ONLY_INCOME = /\b(interest|byaj|byaaj|dividend|commission|dalali|brokerage|incentive|bonus|refund|cashback|cash back|stipend|shagun)\b/;
const ONLY_EXPENSE = new Set(["Fuel", "Electricity & Utilities", "Phone & Internet", "Food & Tea", "Travel", "Transport & Freight", "Office Supplies", "Repairs & Maintenance", "Medical", "Household", "Insurance", "Marketing"]);

export function onlyIncomeWord(text: string): boolean {
  return ONLY_INCOME.test(text.toLowerCase());
}

export function isExpenseOnlyCategory(name: string): boolean {
  return ONLY_EXPENSE.has(name);
}

/** The category a message points to, from the customer's own categories first, then the built-in words. */
export function suggestCategory(text: string, type: MoneyType, custom: string[] = []): { name: string; guessed: boolean } {
  const lower = " " + text.toLowerCase() + " ";
  for (const name of custom) {
    const key = name.toLowerCase().trim();
    if (key.length >= 3 && lower.includes(" " + key)) return { name, guessed: false };
  }
  const rules = type === "INCOME" ? INCOME_RULES : EXPENSE_RULES;
  for (const rule of rules) {
    if (rule.words.test(lower)) return { name: rule.name, guessed: false };
  }
  return { name: OTHER[type], guessed: true };
}

/** Whether any built-in category word appears, and which side it is on. */
export function categoryHint(text: string): { expense: string; income: string } {
  const lower = text.toLowerCase();
  const expense = EXPENSE_RULES.find((rule) => rule.words.test(lower))?.name ?? "";
  const income = INCOME_RULES.find((rule) => rule.words.test(lower))?.name ?? "";
  return { expense, income };
}

/** "fuel", "FUEL ", "food" -> the saved spelling of a known category, or "" when it is new. */
export function matchCategory(input: string, known: string[]): string {
  const key = input.toLowerCase().replace(/[^a-z0-9&]+/g, " ").trim();
  if (!key) return "";
  const exact = known.find((name) => name.toLowerCase() === input.toLowerCase().trim());
  if (exact) return exact;
  const loose = known.find((name) => name.toLowerCase().replace(/[^a-z0-9&]+/g, " ").trim() === key);
  if (loose) return loose;
  const starts = known.filter((name) => name.toLowerCase().startsWith(key) || name.toLowerCase().split(/[\s&]+/).includes(key));
  return starts.length === 1 ? starts[0]! : "";
}

export function cleanCategoryName(input: string): string {
  const value = input.replace(/[^\p{L}\p{N}&/ .-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 40);
  return value.replace(/\b([a-z])/g, (letter) => letter.toUpperCase());
}

export function allCategories(type: MoneyType, custom: { type: MoneyType; name: string }[]): string[] {
  const own = custom.filter((item) => item.type === type).map((item) => item.name);
  const list = [...DEFAULT_CATEGORIES[type].filter((name) => name !== OTHER[type]), ...own.filter((name) => !DEFAULT_CATEGORIES[type].includes(name))];
  return [...list, OTHER[type]];
}

export function typeLabel(type: MoneyType): string {
  return type === "INCOME" ? "Income (aamdani)" : "Expense (kharcha)";
}
