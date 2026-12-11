/**
 * Replies follow the customer's language: Hindi in Devanagari, Hinglish (Roman Hindi) or English.
 * Bot texts are written in Hinglish and translated here, at the moment they are sent.
 */

export type Lang = "hi" | "hinglish" | "en";

const DEVANAGARI = /[\u0900-\u097F]/;

const HINGLISH_WORDS = new Set([
  "hai", "hain", "tha", "thi", "the_hing", "ho", "hoga", "hogi", "hua", "hui", "hue", "karo", "kar", "karna", "karni", "karein", "kijiye", "karun", "karke",
  "kiya", "kiye", "diya", "diye", "de", "do", "dena", "dijiye", "liya", "liye", "lena", "dena", "aaya", "aaye", "aayi", "gaya", "gaye", "gayi", "mila", "mile", "mili",
  "bhejo", "bhej", "bhejiye", "bhejna", "bhejdo", "batao", "bataiye", "dikhao", "dikhaiye", "likho", "likhiye", "likh", "chahiye", "chahie",
  "kya", "kitna", "kitne", "kitni", "kaun", "kaunsa", "kab", "kahan", "kyun", "kaise",
  "ka", "ki", "ke", "ko", "se", "me", "mein", "par", "pe", "aur", "ya", "bhi", "nahi", "nahin", "nhi", "haan", "han", "ji", "theek", "thik",
  "mera", "meri", "mere", "mujhe", "humara", "hamara", "apna", "apne", "aap", "aapka", "aapke", "tum", "ye", "yeh", "wo", "woh", "iska", "uska",
  "aaj", "kal", "parso", "abhi", "phir", "fir", "sab", "saare", "kuch", "koi", "ek", "lac", "lakh", "hazaar", "hazar",
  "bikri", "kharcha", "kharch", "kharid", "kharida", "hisab", "hisaab", "baaki", "baki", "udhaar", "udhar", "paisa", "paise", "rupaye", "rupay",
  "milake", "wala", "wale", "wali", "namaste", "namaskar", "dhanyavaad", "shukriya", "ruko", "pichhla", "pichhli", "last",
]);

/** Words that say nothing about the language, so the previous language of the chat is kept. */
const NEUTRAL = /^(ok|okay|yes|y|no|n|haan|han|ha|cancel|confirm|pdf|help|hi|hello|\d[\d,.\/-]*)$/i;

/**
 * Detects the language of one message. Returns null when the message gives no clue
 * (only a number, "ok", a party name...), so the caller keeps the last language.
 */
export function detectLanguage(text: string): Lang | null {
  const value = text.trim();
  if (!value) return null;
  if (DEVANAGARI.test(value)) return "hi";
  const words = value.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  if (words.every((word) => NEUTRAL.test(word))) return null;
  const ambiguous = new Set(["me", "the", "do", "de", "par", "to", "main", "is", "us", "sale", "hi"]);
  const strongEnglish = new Set(["please", "send", "show", "what", "how", "much", "many", "my", "our", "your", "you", "give", "want", "need", "the", "is", "are", "was", "for", "with", "and", "this", "that", "thanks", "thank", "today", "yesterday", "received", "paid", "sold", "bought", "can", "could", "would", "tell", "get", "of"]);
  let hinglish = 0;
  let english = 0;
  for (const word of words) {
    if (HINGLISH_WORDS.has(word) && !ambiguous.has(word) && word !== "last") hinglish += 1;
    if (strongEnglish.has(word)) english += 1;
  }
  if (hinglish > 0) return "hinglish";
  if (english > 0) return "en";
  if (words.some((word) => ["me", "ka", "ki", "ke", "ko", "se", "hai"].includes(word)) && words.length > 1) return "hinglish";
  return null;
}

export function langFromStored(value: string | null | undefined): Lang {
  return value === "HINDI" ? "hi" : value === "ENGLISH" ? "en" : "hinglish";
}

export function langToStored(lang: Lang): "HINDI" | "HINGLISH" | "ENGLISH" {
  return lang === "hi" ? "HINDI" : lang === "en" ? "ENGLISH" : "HINGLISH";
}

type Pair = [string, string];

/** Longest phrases first, so a phrase is translated before its parts. */
const EN: Pair[] = [
  ["kis party ko hua?", "- which party was it paid to?"],
  ["kis party se hua?", "- which party was it received from?"],
  ["kis party ko", "- which party was it paid to"],
  ["kis party se", "- which party was it received from"],
  ["rows me party / amount / type nahi mila.)", "row(s) had no party / amount / type.)"],
  ["par pehle se hai. Update existing, Create new, ya Cancel?", "is already used by . Update existing, Create new, or cancel?"],
  ["ya: sale to Ramesh Traders rs 11800 18% cash. Saare tarike: help", "or: sale to Ramesh Traders rs 11800 18% cash. All ways: help"],
  ["Theek hai, ", "Okay, "],
  ["Save karne ke liye haan likhiye. Badalna ho to likh dijiye (jaise: receipt hai, purchase hai, date 12-12-2026, cash), ya cancel.", "Reply yes to save. To change something, write it (e.g. it is a receipt, it is a purchase, date 12-12-2026, cash), or cancel."],
  ["Save karne ke liye haan likhiye. Kuch badalna ho to likh dijiye (jaise: date 12-12-2026, cash), ya cancel.", "Reply yes to save. To change something, write it (e.g. date 12-12-2026, cash), or cancel."],
  ["Theek hai, save nahi kiya. Kya badalna hai likh dijiye (jaise: amount 1 lac, date 10-12-2026, purchase hai), ya cancel likhiye.", "Okay, not saved. Write what to change (e.g. amount 1 lac, date 10-12-2026, it is a purchase), or write cancel."],
  ["Maaf kijiye, is file se entry samajh nahi aayi, kuch save nahi kiya.", "Sorry, I could not read an entry from this file. Nothing was saved."],
  ["Saaf photo / PDF bhejiye (poora bill dikhe), ya Excel me Date, Party, Amount columns ke saath. Ya seedha likh dijiye, jaise: Ayush Enterprises se 1 lac aaya +18% GST.", "Please send a clear photo / PDF (whole bill visible), or an Excel with Date, Party, Amount columns. Or just type it, e.g. Ayush Enterprises se 1 lac aaya +18% GST."],
  ["Excel me type ka column nahi mila. Dobara bhejiye aur caption me likhiye: sale, purchase ya expense (ya sheet me Type column rakhiye).", "No type column found in the Excel. Send it again with a caption: sale, purchase or expense (or add a Type column to the sheet)."],
  ["Photo / PDF padhne ki suvidha abhi on nahi hai. Entry seedha likh dijiye, ya Excel/CSV bhejiye.", "Reading photos / PDFs is not switched on right now. Please type the entry, or send an Excel/CSV."],
  ["Ye file type main padh nahi sakta. Bill ki photo, PDF ya Excel/CSV bhejiye.", "I cannot read this file type. Please send a photo of the bill, a PDF or an Excel/CSV."],
  ["File bahut badi hai (photo 5 MB, baaki 10 MB tak). Chhoti photo ya PDF bhejiye.", "The file is too big (photo up to 5 MB, others up to 10 MB). Please send a smaller photo or PDF."],
  ["File padhne me dikkat aayi. Thodi der baad dobara bhej dijiye, ya entry seedha likh dijiye.", "There was a problem reading the file. Please send it again in a while, or type the entry."],
  ["File padhne me abhi dikkat aa rahi hai, thodi der baad dobara bhejiye.", "There is a problem reading files right now. Please send it again in a while."],
  ["File download nahi ho payi. Ek baar dobara bhej dijiye.", "The file could not be downloaded. Please send it once more."],
  ["Ye photo format samajh nahi aaya. JPG ya PNG photo bhejiye.", "I could not read this photo format. Please send a JPG or PNG photo."],
  ["Aapka Practiq account abhi band hai, isliye yeh entry save nahi hui. Dobara chalu karwane ke liye admin se baat karein.", "Your Practiq account is switched off, so this entry was not saved. Please contact the admin to switch it on again."],
  ["Ab aap yahin WhatsApp par sale, purchase, payment, receipt aur apne clients ki entry bhej sakte hain. Examples ke liye help likhiye.", "You can now send sale, purchase, payment, receipt and client entries right here on WhatsApp. Write help for examples."],
  ["Namaste! Main aapka hisab-kitab bot hoon. Entries aise bhejo:", "Hello! I am your accounting bot. Send entries like this:"],
  ["Apni bhasha me seedha bhi likh sakte ho, jaise: Ayush Enterprises se 1 lac aaya +18% GST kal", "You can also write plainly in your own language, e.g. Ayush Enterprises se 1 lac aaya +18% GST kal"],
  ["Kuch detail chhoot gayi to main puch lunga. Chalti entry rokni ho to cancel likho.", "If a detail is missing I will ask for it. To stop the current entry, write cancel."],
  ["Maaf kijiye, yeh samajh nahi aaya, isliye kuch save nahi kiya.", "Sorry, I did not understand that, so nothing was saved."],
  ["Maaf kijiye, ye samajh nahi aaya, kuch save nahi kiya.", "Sorry, I did not understand that. Nothing was saved."],
  ["Seedha likh sakte ho, jaise: Ayush Enterprises se 1 lac aaya +18% GST kal", "You can type it plainly, e.g. Ayush Enterprises se 1 lac aaya +18% GST kal"],
  ["Saare tarike dekhne ke liye help likho.", "Write help to see all the ways."],
  ["Saare tarike: help", "all ways: help"],
  ["Kaunsi report chahiye? sales, purchase, outstanding, bank ya gst (jaise: sales report nov)", "Which report do you want? sales, purchase, outstanding, bank or gst (e.g. sales report nov)"],
  ["Ye kis cheez ki entry hai? sale, purchase, payment mila (receipt) ya payment diya?", "What kind of entry is this? sale, purchase, payment received (receipt) or payment made?"],
  ["Ye sale bill hai ya payment mila hai? (sale / payment)", "Is this a sale bill or a payment received? (sale / payment)"],
  ["Ye purchase bill hai ya payment diya hai? (purchase / payment)", "Is this a purchase bill or a payment made? (purchase / payment)"],
  ["Number likhiye, ya naya party banana ho to naya likhiye.", "Write the number, or write naya to create a new party."],
  ["Poora sahi naam ya GSTIN ke saath dobara bhejiye.", "Please send it again with the full correct name or GSTIN."],
  ["Is naam se milte-julte party pehle se hain:", "Similar parties already exist with this name:"],
  ["Purani details nahi badli. Badalni ho to 'update' likh ke bhejiye.", "Old details were not changed. To change them, send it with 'update'."],
  ["Client/party ka naam bhi likhiye, jaise: client add Ramesh Traders 9876543210 GSTIN 22AAAAA0000A1Z5", "Please also write the client/party name, e.g. client add Ramesh Traders 9876543210 GSTIN 22AAAAA0000A1Z5"],
  ["Entry seedhe likh dijiye, jaise: Ayush Enterprises se 1 lac aaya +18% GST. Examples ke liye help.", "Please type the entry, e.g. Ayush Enterprises se 1 lac aaya +18% GST. Write help for examples."],
  ["Theek hai, chalti entry cancel kar di. Kuch save nahi hua.", "Okay, the current entry is cancelled. Nothing was saved."],
  ["Theek hai, chalti entry cancel kar di.", "Okay, the current entry is cancelled."],
  ["Theek hai, maine yeh entry cancel kar di.", "Okay, I cancelled this entry."],
  ["Abhi koi entry chal nahi rahi thi.", "No entry was in progress."],
  ["(Entry chhodni ho to cancel likhiye.)", "(Write cancel to drop the entry.)"],
  ["Haan bhejo to Tally me daalun, Nahi to cancel.", "Send yes to put it in Tally, no to cancel."],
  ["Yeh bill pehle se Tally queue me hai:", "This bill is already in the Tally queue:"],
  ["Party ka hisab dekhne ke liye party ka naam likhiye, jaise: Akash Trader ka hisab", "To see a party's account, write the party name, e.g. Akash Trader ka hisab"],
  ["PDF chahiye to 'pdf bhejo' likhiye.", "For the PDF, write 'pdf bhejo'."],
  ["_Sirf aapke khud ke books. Excel aur PDF saath me hai._", "_Only your own books. Excel and PDF are attached._"],
  ["Sirf aapke khud ke books. Excel aur PDF saath me hai.", "Only your own books. Excel and PDF are attached."],
  ["(nahi diya, unregistered maana (GSTIN ho to likh dijiye))", "(not given, treated as unregistered (write the GSTIN if there is one))"],
  ["nahi diya, unregistered maana (GSTIN ho to likh dijiye)", "not given, treated as unregistered (write the GSTIN if there is one)"],
  ["ko GST se pehle ka maana. Agar GST milake tha to milake likhiye.)", "was taken as before GST. If it included GST, write milake.)"],
  ["(new party, list me jod dunga)", "(new party, I will add it to the list)"],
  ["Nayi party list me jod di:", "Added new party to the list:"],
  ["pehle se list me hai (existing party).", "is already in the list (existing party)."],
  ["Nayi details jod di.", "New details added."],
  ["Koi nayi detail nahi thi.", "There were no new details."],
  ["Naya client save ho gaya (new party):", "New client saved (new party):"],
  ["Entry check kar lijiye:", "Please check the entry:"],
  ["Is party ki koi entry nahi hai.", "There are no entries for this party."],
  ["Balance: settled (koi lena-dena nahi)", "Balance: settled (nothing due)"],
  ["Party ka naam kya hai?", "What is the party name?"],
  ["Amount kitna hai? (jaise 1 lac, 50k, 11800)", "What is the amount? (e.g. 1 lac, 50k, 11800)"],
  ["GST kitna % hai? (0, 5, 12, 18 ya 28)", "What is the GST %? (0, 5, 12, 18 or 28)"],
  ["Poora message dobara bhejiye, jaise:", "Please send the full message again, e.g."],
  ["ka amount kitna hai?", "- what is the amount?"],
  ["Aapka Practiq account chalu ho gaya", "Your Practiq account is now active"],
  ["Aapke pehle bheje messages:", "Messages you sent earlier:"],
  ["Skip hui rows:", "Skipped rows:"],
  ["party ka naam nahi mila", "party name not found"],
  ["type samajh nahi aaya", "type not understood"],
  ["amount nahi mila", "amount not found"],
  ["entries save hone ka wait kar rahi hain. Save karne ke liye haan, chhodne ke liye cancel likhiye.", "entries are waiting to be saved. Write yes to save, cancel to drop them."],
  ["entries me se kuch save nahi kiya.", "entries, nothing was saved."],
  ["entries pehle se Tally queue me thi, dobara nahi daali.", "entries were already in the Tally queue and were not added again."],
  ["entries save nahi ho payi, unhe dobara bhej dijiye.", "entries could not be saved. Please send them again."],
  ["Books / Parties me dekh sakte ho. Sab Tally queue me hain.", "You can see them in Books / Parties. All are in the Tally queue."],
  ["save karne ke liye haan likhiye. Kuch save nahi karna to cancel likhiye.", "entries. Reply yes to save them all. Write cancel to save nothing."],
  ["Kisme entry karun?", "Which one should I use?"],
  ["Samjha nahi.", "I did not understand."],
  ["number ka koi invoice nahi mila.", ": no invoice found with this number."],
  ["Aakhri invoice:", "Last invoice:"],
  ["Uske liye 'pdf bhejo' likhiye.", "For that one, write 'pdf bhejo'."],
  ["Abhi koi sale ya purchase entry nahi hai, isliye PDF nahi bhej sakta.", "There is no sale or purchase entry yet, so I cannot send a PDF."],
  ["Lena hai (customers se):", "To receive (from customers):"],
  ["Dena hai (suppliers ko):", "To pay (to suppliers):"],
  ["(advance diya)", "(advance paid)"],
  ["(advance liya)", "(advance received)"],
  ["(lena hai)", "(to receive)"],
  ["(dena hai)", "(to pay)"],
  ["Lena hai:", "To receive:"],
  ["Dena hai:", "To pay:"],
  ["Pichhli entries:", "Recent entries:"],
  ["Output GST (sale par):", "Output GST (on sales):"],
  ["Input GST (purchase par):", "Input GST (on purchases):"],
  ["(last entry ", "(last entry "],
  ["date nahi mili", "no date"],
  ["Koi nahi", "None"],
  ["padh li.", "read."],
  ["entries mili", "entries found"],
  ["row skip.", "row(s) skipped."],
  ["Payment mila (receipt)", "Payment received (receipt)"],
  ["Payment diya", "Payment made"],
  ["Sale (bikri)", "Sale"],
  ["Purchase (kharid)", "Purchase"],
  ["Expense (kharcha)", "Expense"],
  ["save ho gaya", "saved"],
  ["save ho gayi", "saved"],
  ["save ho gaye", "saved"],
  ["ka hisab:", "- account:"],
  [" se milte-julte ", ": similar "],
  [" party hain.", " parties found."],
];

const HI: Pair[] = [
  ["kis party ko hua?", "किस पार्टी को हुआ?"],
  ["kis party se hua?", "किस पार्टी से हुआ?"],
  ["rows me party / amount / type nahi mila.)", "row में party / amount / type नहीं मिला।)"],
  ["par pehle se hai. Update existing, Create new, ya Cancel?", "पर पहले से है। Update existing, Create new, या Cancel?"],
  ["ya: sale to Ramesh Traders rs 11800 18% cash. Saare tarike: help", "या: sale to Ramesh Traders rs 11800 18% cash. सभी तरीके: help"],
  ["Save karne ke liye haan likhiye. Badalna ho to likh dijiye (jaise: receipt hai, purchase hai, date 12-12-2026, cash), ya cancel.", "सेव करने के लिए haan लिखिए। कुछ बदलना हो तो लिख दीजिए (जैसे: receipt है, purchase है, date 12-12-2026, cash), या cancel।"],
  ["Save karne ke liye haan likhiye. Kuch badalna ho to likh dijiye (jaise: date 12-12-2026, cash), ya cancel.", "सेव करने के लिए haan लिखिए। कुछ बदलना हो तो लिख दीजिए (जैसे: date 12-12-2026, cash), या cancel।"],
  ["Theek hai, save nahi kiya. Kya badalna hai likh dijiye (jaise: amount 1 lac, date 10-12-2026, purchase hai), ya cancel likhiye.", "ठीक है, सेव नहीं किया। क्या बदलना है लिख दीजिए (जैसे: amount 1 lac, date 10-12-2026, purchase है), या cancel लिखिए।"],
  ["Maaf kijiye, is file se entry samajh nahi aayi, kuch save nahi kiya.", "माफ़ कीजिए, इस फ़ाइल से एंट्री समझ नहीं आई, कुछ सेव नहीं किया।"],
  ["Saaf photo / PDF bhejiye (poora bill dikhe), ya Excel me Date, Party, Amount columns ke saath. Ya seedha likh dijiye, jaise: Ayush Enterprises se 1 lac aaya +18% GST.", "साफ़ फ़ोटो / PDF भेजिए (पूरा बिल दिखे), या Date, Party, Amount कॉलम वाली Excel भेजिए। या सीधे लिख दीजिए, जैसे: Ayush Enterprises se 1 lac aaya +18% GST।"],
  ["Excel me type ka column nahi mila. Dobara bhejiye aur caption me likhiye: sale, purchase ya expense (ya sheet me Type column rakhiye).", "Excel में type का कॉलम नहीं मिला। दोबारा भेजिए और कैप्शन में लिखिए: sale, purchase या expense (या शीट में Type कॉलम रखिए)।"],
  ["Photo / PDF padhne ki suvidha abhi on nahi hai. Entry seedha likh dijiye, ya Excel/CSV bhejiye.", "फ़ोटो / PDF पढ़ने की सुविधा अभी चालू नहीं है। एंट्री सीधे लिख दीजिए, या Excel/CSV भेजिए।"],
  ["Ye file type main padh nahi sakta. Bill ki photo, PDF ya Excel/CSV bhejiye.", "यह फ़ाइल टाइप मैं पढ़ नहीं सकता। बिल की फ़ोटो, PDF या Excel/CSV भेजिए।"],
  ["File bahut badi hai (photo 5 MB, baaki 10 MB tak). Chhoti photo ya PDF bhejiye.", "फ़ाइल बहुत बड़ी है (फ़ोटो 5 MB, बाकी 10 MB तक)। छोटी फ़ोटो या PDF भेजिए।"],
  ["File padhne me dikkat aayi. Thodi der baad dobara bhej dijiye, ya entry seedha likh dijiye.", "फ़ाइल पढ़ने में दिक्कत आई। थोड़ी देर बाद दोबारा भेज दीजिए, या एंट्री सीधे लिख दीजिए।"],
  ["File padhne me abhi dikkat aa rahi hai, thodi der baad dobara bhejiye.", "फ़ाइल पढ़ने में अभी दिक्कत आ रही है, थोड़ी देर बाद दोबारा भेजिए।"],
  ["File download nahi ho payi. Ek baar dobara bhej dijiye.", "फ़ाइल डाउनलोड नहीं हो पाई। एक बार दोबारा भेज दीजिए।"],
  ["Ye photo format samajh nahi aaya. JPG ya PNG photo bhejiye.", "यह फ़ोटो फ़ॉर्मेट समझ नहीं आया। JPG या PNG फ़ोटो भेजिए।"],
  ["Aapka Practiq account abhi band hai, isliye yeh entry save nahi hui. Dobara chalu karwane ke liye admin se baat karein.", "आपका Practiq अकाउंट अभी बंद है, इसलिए यह एंट्री सेव नहीं हुई। दोबारा चालू करवाने के लिए एडमिन से बात करें।"],
  ["Ab aap yahin WhatsApp par sale, purchase, payment, receipt aur apne clients ki entry bhej sakte hain. Examples ke liye help likhiye.", "अब आप यहीं WhatsApp पर sale, purchase, payment, receipt और अपने clients की एंट्री भेज सकते हैं। उदाहरण के लिए help लिखिए।"],
  ["Namaste! Main aapka hisab-kitab bot hoon. Entries aise bhejo:", "नमस्ते! मैं आपका हिसाब-किताब बॉट हूँ। एंट्री ऐसे भेजें:"],
  ["Apni bhasha me seedha bhi likh sakte ho, jaise: Ayush Enterprises se 1 lac aaya +18% GST kal", "अपनी भाषा में सीधे भी लिख सकते हैं, जैसे: Ayush Enterprises se 1 lac aaya +18% GST kal"],
  ["Kuch detail chhoot gayi to main puch lunga. Chalti entry rokni ho to cancel likho.", "कोई डिटेल छूट गई तो मैं पूछ लूँगा। चलती एंट्री रोकनी हो तो cancel लिखें।"],
  ["Maaf kijiye, yeh samajh nahi aaya, isliye kuch save nahi kiya.", "माफ़ कीजिए, यह समझ नहीं आया, इसलिए कुछ सेव नहीं किया।"],
  ["Maaf kijiye, ye samajh nahi aaya, kuch save nahi kiya.", "माफ़ कीजिए, यह समझ नहीं आया, कुछ सेव नहीं किया।"],
  ["Seedha likh sakte ho, jaise: Ayush Enterprises se 1 lac aaya +18% GST kal", "सीधे लिख सकते हैं, जैसे: Ayush Enterprises se 1 lac aaya +18% GST kal"],
  ["Saare tarike dekhne ke liye help likho.", "सारे तरीके देखने के लिए help लिखें।"],
  ["Saare tarike: help", "सारे तरीके: help"],
  ["Kaunsi report chahiye? sales, purchase, outstanding, bank ya gst (jaise: sales report nov)", "कौन सी रिपोर्ट चाहिए? sales, purchase, outstanding, bank या gst (जैसे: sales report nov)"],
  ["Ye kis cheez ki entry hai? sale, purchase, payment mila (receipt) ya payment diya?", "यह किस चीज़ की एंट्री है? sale, purchase, payment मिला (receipt) या payment दिया?"],
  ["Ye sale bill hai ya payment mila hai? (sale / payment)", "यह sale बिल है या payment मिला है? (sale / payment)"],
  ["Ye purchase bill hai ya payment diya hai? (purchase / payment)", "यह purchase बिल है या payment दिया है? (purchase / payment)"],
  ["Number likhiye, ya naya party banana ho to naya likhiye.", "नंबर लिखिए, या नया पार्टी बनाना हो तो naya लिखिए।"],
  ["Poora sahi naam ya GSTIN ke saath dobara bhejiye.", "पूरा सही नाम या GSTIN के साथ दोबारा भेजिए।"],
  ["Is naam se milte-julte party pehle se hain:", "इस नाम से मिलती-जुलती पार्टी पहले से हैं:"],
  ["Purani details nahi badli. Badalni ho to 'update' likh ke bhejiye.", "पुरानी डिटेल नहीं बदली। बदलनी हो तो 'update' लिखकर भेजिए।"],
  ["Client/party ka naam bhi likhiye, jaise: client add Ramesh Traders 9876543210 GSTIN 22AAAAA0000A1Z5", "क्लाइंट/पार्टी का नाम भी लिखिए, जैसे: client add Ramesh Traders 9876543210 GSTIN 22AAAAA0000A1Z5"],
  ["Entry seedhe likh dijiye, jaise: Ayush Enterprises se 1 lac aaya +18% GST. Examples ke liye help.", "एंट्री सीधे लिख दीजिए, जैसे: Ayush Enterprises se 1 lac aaya +18% GST। उदाहरण के लिए help।"],
  ["Theek hai, chalti entry cancel kar di. Kuch save nahi hua.", "ठीक है, चलती एंट्री कैंसल कर दी। कुछ सेव नहीं हुआ।"],
  ["Theek hai, chalti entry cancel kar di.", "ठीक है, चलती एंट्री कैंसल कर दी।"],
  ["Theek hai, maine yeh entry cancel kar di.", "ठीक है, मैंने यह एंट्री कैंसल कर दी।"],
  ["Abhi koi entry chal nahi rahi thi.", "अभी कोई एंट्री चल नहीं रही थी।"],
  ["(Entry chhodni ho to cancel likhiye.)", "(एंट्री छोड़नी हो तो cancel लिखिए।)"],
  ["Haan bhejo to Tally me daalun, Nahi to cancel.", "haan भेजें तो Tally में डालूँ, नहीं तो cancel।"],
  ["Yeh bill pehle se Tally queue me hai:", "यह बिल पहले से Tally क्यू में है:"],
  ["Party ka hisab dekhne ke liye party ka naam likhiye, jaise: Akash Trader ka hisab", "पार्टी का हिसाब देखने के लिए पार्टी का नाम लिखिए, जैसे: Akash Trader ka hisab"],
  ["PDF chahiye to 'pdf bhejo' likhiye.", "PDF चाहिए तो 'pdf bhejo' लिखिए।"],
  ["_Sirf aapke khud ke books. Excel aur PDF saath me hai._", "_सिर्फ़ आपकी अपनी बुक्स। Excel और PDF साथ में है।_"],
  ["Sirf aapke khud ke books. Excel aur PDF saath me hai.", "सिर्फ़ आपकी अपनी बुक्स। Excel और PDF साथ में है।"],
  ["nahi diya, unregistered maana (GSTIN ho to likh dijiye)", "नहीं दिया, अनरजिस्टर्ड माना (GSTIN हो तो लिख दीजिए)"],
  ["ko GST se pehle ka maana. Agar GST milake tha to milake likhiye.)", "को GST से पहले का माना। अगर GST मिलाकर था तो milake लिखिए।)"],
  ["(new party, list me jod dunga)", "(नई पार्टी, लिस्ट में जोड़ दूँगा)"],
  ["Nayi party list me jod di:", "नई पार्टी लिस्ट में जोड़ दी:"],
  ["pehle se list me hai (existing party).", "पहले से लिस्ट में है (existing party)।"],
  ["Nayi details jod di.", "नई डिटेल जोड़ दी।"],
  ["Koi nayi detail nahi thi.", "कोई नई डिटेल नहीं थी।"],
  ["Naya client save ho gaya (new party):", "नया क्लाइंट सेव हो गया (new party):"],
  ["Entry check kar lijiye:", "एंट्री चेक कर लीजिए:"],
  ["Is party ki koi entry nahi hai.", "इस पार्टी की कोई एंट्री नहीं है।"],
  ["Balance: settled (koi lena-dena nahi)", "बैलेंस: सेटल्ड (कोई लेना-देना नहीं)"],
  ["Party ka naam kya hai?", "पार्टी का नाम क्या है?"],
  ["Amount kitna hai? (jaise 1 lac, 50k, 11800)", "राशि कितनी है? (जैसे 1 lac, 50k, 11800)"],
  ["GST kitna % hai? (0, 5, 12, 18 ya 28)", "GST कितना % है? (0, 5, 12, 18 या 28)"],
  ["Poora message dobara bhejiye, jaise:", "पूरा मैसेज दोबारा भेजिए, जैसे:"],
  ["ka amount kitna hai?", "का अमाउंट कितना है?"],
  ["Aapka Practiq account chalu ho gaya", "आपका Practiq अकाउंट चालू हो गया"],
  ["Aapke pehle bheje messages:", "आपके पहले भेजे मैसेज:"],
  ["Skip hui rows:", "छोड़ी गई rows:"],
  ["party ka naam nahi mila", "पार्टी का नाम नहीं मिला"],
  ["type samajh nahi aaya", "टाइप समझ नहीं आया"],
  ["amount nahi mila", "अमाउंट नहीं मिला"],
  ["entries save hone ka wait kar rahi hain. Save karne ke liye haan, chhodne ke liye cancel likhiye.", "एंट्री सेव होने का इंतज़ार कर रही हैं। सेव करने के लिए haan, छोड़ने के लिए cancel लिखिए।"],
  ["entries me se kuch save nahi kiya.", "एंट्री में से कुछ सेव नहीं किया।"],
  ["entries pehle se Tally queue me thi, dobara nahi daali.", "एंट्री पहले से Tally क्यू में थीं, दोबारा नहीं डालीं।"],
  ["entries save nahi ho payi, unhe dobara bhej dijiye.", "एंट्री सेव नहीं हो पाईं, उन्हें दोबारा भेज दीजिए।"],
  ["Books / Parties me dekh sakte ho. Sab Tally queue me hain.", "Books / Parties में देख सकते हैं। सब Tally क्यू में हैं।"],
  ["save karne ke liye haan likhiye. Kuch save nahi karna to cancel likhiye.", "सेव करने के लिए haan लिखिए। कुछ सेव नहीं करना तो cancel लिखिए।"],
  ["Kisme entry karun?", "किसमें एंट्री करूँ?"],
  ["Samjha nahi.", "समझा नहीं।"],
  ["number ka koi invoice nahi mila.", "नंबर का कोई invoice नहीं मिला।"],
  ["Aakhri invoice:", "आख़िरी invoice:"],
  ["Uske liye 'pdf bhejo' likhiye.", "उसके लिए 'pdf bhejo' लिखिए।"],
  ["Abhi koi sale ya purchase entry nahi hai, isliye PDF nahi bhej sakta.", "अभी कोई sale या purchase एंट्री नहीं है, इसलिए PDF नहीं भेज सकता।"],
  ["Lena hai (customers se):", "लेना है (customers से):"],
  ["Dena hai (suppliers ko):", "देना है (suppliers को):"],
  ["(advance diya)", "(एडवांस दिया)"],
  ["(advance liya)", "(एडवांस लिया)"],
  ["(lena hai)", "(लेना है)"],
  ["(dena hai)", "(देना है)"],
  ["Lena hai:", "लेना है:"],
  ["Dena hai:", "देना है:"],
  ["Pichhli entries:", "पिछली एंट्री:"],
  ["Output GST (sale par):", "Output GST (sale पर):"],
  ["Input GST (purchase par):", "Input GST (purchase पर):"],
  ["(last entry ", "(आख़िरी एंट्री "],
  ["date nahi mili", "तारीख़ नहीं मिली"],
  ["Koi nahi", "कोई नहीं"],
  ["padh li.", "पढ़ ली।"],
  ["entries mili", "एंट्री मिलीं"],
  ["row skip.", "row छोड़ी।"],
  ["Payment mila (receipt)", "Payment मिला (receipt)"],
  ["Payment diya", "Payment दिया"],
  ["Sale (bikri)", "Sale (बिक्री)"],
  ["Purchase (kharid)", "Purchase (ख़रीद)"],
  ["Expense (kharcha)", "Expense (ख़र्च)"],
  ["save ho gaya", "सेव हो गया"],
  ["save ho gayi", "सेव हो गई"],
  ["save ho gaye", "सेव हो गए"],
  ["ka hisab:", "का हिसाब:"],
  [" se milte-julte ", " से मिलती-जुलती "],
  [" party hain.", " पार्टी हैं।"],
  [" se ", " से "],
  ["Sab ", "सभी "],
  ["Theek hai, ", "ठीक है, "],
];

const sorted = (pairs: Pair[]) => [...pairs].sort((a, b) => b[0].length - a[0].length);
const EN_SORTED = sorted(EN);
const HI_SORTED = sorted(HI);

/** Translates a Hinglish bot text. Numbers, amounts, dates and invoice numbers are left as they are. */
export function localize(text: string, lang: Lang): string {
  if (lang === "hinglish" || !text) return text;
  let out = text;
  for (const [from, to] of lang === "en" ? EN_SORTED : HI_SORTED) {
    if (out.includes(from)) out = out.split(from).join(to);
  }
  if (lang === "en") {
    out = out.replace(/\) se \(/g, ") to (").replace(/(\d) se (\d)/g, "$1 to $2");
    // Payment / receipt confirmation: "₹5000 Sharma Steel ko (cash)" -> "₹5000 to Sharma Steel (cash)".
    out = out.replace(/^(✅ (?:Payment|Receipt)[^\n]*?₹[\d,.]+ )(.+?) ko \(/m, "$1to $2 (").replace(/^(✅ (?:Payment|Receipt)[^\n]*?₹[\d,.]+ )(.+?) se \(/m, "$1from $2 (");
    out = out.replace(/\(ab tak\)/g, "(till now)");
    // "Yeh GSTIN X is already used by ." -> "Yeh GSTIN is already used by X."
    out = out.replace(/Yeh GSTIN (.+?) is already used by \./g, "Yeh GSTIN is already used by $1.");
  } else {
    out = out.replace(/\(ab tak\)/g, "(अब तक)");
    out = out.replace(/^(✅ (?:Payment|Receipt)[^\n]*?₹[\d,.]+ .+?) ko \(/m, "$1 को (").replace(/^(✅ (?:Payment|Receipt)[^\n]*?₹[\d,.]+ .+?) se \(/m, "$1 से (");
  }
  return out;
}
