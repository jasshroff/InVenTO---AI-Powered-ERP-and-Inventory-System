"""Training data for InVenTO's intent model, generated from scratch.

Every intent has phrase templates in English, Hinglish (Hindi in Latin script) and Hindi
(Devanagari) with slots such as {period} or {item}. Generation fills the slots, then adds the
noise real speech transcripts have: wake words, filler words, dropped words and typos.

HELD_OUT is hand-written separately with different wording and is never used for training —
it measures how well the model understands phrasings it has not seen.
"""
import random

INTENTS = [
    "cash_position", "sales_summary", "stock_summary", "search_items", "low_stock", "metal_rates",
    "update_rate", "customer_info", "receivables", "payables", "scheme_status", "order_status",
    "gst_summary", "profit_loss", "expenses_summary", "old_gold_stock", "top_selling", "invoice_lookup",
    "approvals_pending", "navigate", "greeting", "out_of_scope",
]

SLOTS = {
    "period": ["today", "aaj", "aaj ka", "yesterday", "kal", "this week", "is hafte", "this month", "is mahine",
               "last month", "pichle mahine", "last week", "this year", "is saal", "so far", "abhi tak", "this financial year"],
    "cat": ["gold", "silver", "diamond", "platinum", "sona", "sone", "chandi", "heera"],
    "item": ["necklace", "necklaces", "ring", "rings", "bangle", "bangles", "chain", "chains", "earrings", "jhumka", "jhumkas",
             "mangalsutra", "pendant", "kada", "anklet", "payal", "bracelet", "coin", "gold coin", "haar", "nose pin", "set", "tops"],
    "name": ["Asha Verma", "Rakesh", "Priya Mehta", "Sunita ji", "Ramesh Patel", "Mohan Lal", "Anita", "Suresh Soni", "Kavita",
             "Deepak Jain", "Meena", "Vijay", "Pooja Agrawal", "Harish bhai", "Neha", "Gopal", "Lakshmi", "Arjun Shah"],
    "phone": ["9425011111", "9820022222", "9893033333", "7000012345", "8123456789"],
    "amount": ["50000", "1 lakh", "2 lakh", "75 thousand", "50k", "25,000", "1.5 lakh", "30 hazaar", "3 lakh", "10000"],
    "weight": ["10 grams", "5 g", "20 gram", "8 gm", "15 grams", "2 gram"],
    "purity": ["22k", "24 carat", "18 karat", "22 carat", "14k", "925", "24k"],
    "page": ["billing", "inventory", "customers", "schemes", "orders", "repairs", "accounts", "reports", "settings",
             "dashboard", "purchases", "tags", "staff", "gst", "analytics", "messaging", "old gold", "stock", "invoices"],
    "rate": ["7100", "7,250", "6980", "96", "7000", "95.5", "7640", "3200"],
    "rkey": ["22 carat", "22k", "24 carat", "24k", "18k", "gold", "silver", "chandi", "sone ka", "platinum"],
    "inv": ["12", "0045", "SGV/2026-27/0012", "number 7", "45", "0003"],
    "month": ["september", "august", "this month", "last month", "october", "is mahine"],
}

T = {
    "cash_position": [
        'how much money is in the shop right now', 'what is the balance in the cash drawer', 'dukaan mein kitna paisa hai', 'tell me how much cash and upi we collected', 'money in hand and bank', 'counter pe kitna cash hai', "what's the liquid money available", 'how much can I deposit in bank today', 'rokad kitni hai', 'cash register total', 'how much money is lying in the drawer', 'paisa kitna hai',
        "show me the cash in hand", "how much cash do we have", "cash in hand", "what is the cash balance", "how much money is in the galla",
        "cash kitna hai", "galla mein kitna paisa hai", "bank balance kitna hai", "how much money do we have in the bank", "cash position",
        "what's our cash and bank position", "kitna cash pada hai", "how much cash came in {period}", "{period} kitna cash aaya",
        "total money available", "tell me the cash we have", "cash counter balance", "bank mein kitne paise hain",
        "कैश कितना है", "गल्ले में कितना पैसा है", "बैंक बैलेंस बताओ", "आज कितना कैश आया",
    ],
    "sales_summary": [
        'how much did the counter bill {period}', 'what did we earn from sales {period}', 'number of invoices {period}', '{period} ka galla kitna hua', 'how many customers bought {period}', 'sales numbers please', 'how are sales going', 'total billing amount {period}', "what's the sales total for {period}", 'kitne ka maal bika {period}', '{period} kitne ka business hua', 'give me the sales update', 'how much jewellery did we sell {period}', "day's sale", 'business kaisa chal raha hai',
        "{period} sales", "what were {period} sales", "how much did we sell {period}", "sales {period}", "{period} ki bikri kitni hui",
        "kitni bikri hui {period}", "how many bills {period}", "revenue {period}", "turnover {period}", "{period} ka business kaisa raha",
        "what is the total sale {period}", "how much business {period}", "show sales report for {period}", "sales figure {period}",
        "{period} kitne bill bane", "collection {period}", "how did we do {period}", "total sales", "how much gold did we sell {period}",
        "{period} kitna becha", "sale kitni hui", "bikri batao", "{period} ki sale", "आज की बिक्री कितनी हुई", "{period} बिक्री बताओ",
        "इस महीने कितनी सेल हुई", "कल कितने बिल बने",
    ],
    "stock_summary": [
        "what's lying on the shelves", 'how much jewellery is there in the showroom', 'value of all our pieces', 'stock report', 'total gold weight in the shop', 'how many grams of {cat} do we hold', 'showroom mein kitna maal hai', 'stock ki position batao', 'how much inventory do we carry', 'counter pe kitne piece hain', 'count of items in stock', 'inventory valuation',
        "how much {cat} stock do we have", "{cat} stock", "stock summary", "how much stock is there", "total inventory", "kitna maal hai",
        "{cat} kitna hai stock mein", "how many pieces in stock", "what is our inventory worth", "stock ki value batao", "inventory status",
        "how much {cat} jewellery do we have", "total weight of {cat} in stock", "stock mein kitna {cat} hai", "value of stock today",
        "how many items are available", "show me the stock", "what do we have in stock", "maal kitna pada hai",
        "स्टॉक में कितना सोना है", "कितना माल है", "चांदी का स्टॉक बताओ",
    ],
    "search_items": [
        'customer is looking for a {item}', 'anything in {item} for around {amount}', 'suggest {item} within budget {amount}', 'light weight {item} under {weight}', 'what {item} can I show a customer', '{item} ka design dikhao', 'budget {amount} mein {item}', 'show available {item}', 'is there a {purity} {item} in stock', 'cheap {item}', 'heavy {cat} {item}', '{item} kitne ke hain',
        "show me {cat} {item} under {amount}", "do we have any {item}", "{item} under {amount}", "find {purity} {item}",
        "{cat} {item} above {weight}", "show {item} below {amount}", "any {cat} {item} in stock", "{item} dikhao", "{amount} ke andar {item}",
        "{purity} {item} chahiye", "search {item}", "find a {item} for a customer around {amount}", "{item} less than {weight}",
        "which {item} do we have", "list {cat} {item}", "show {purity} {cat} {item}", "koi {item} hai kya", "{cat} ke {item} dikhao",
        "customer wants a {item} within {amount}", "{item} heavier than {weight}", "सोने की {item} दिखाओ", "{amount} तक के {item}",
    ],
    "low_stock": [
        'which items are almost finished', "what's about to run out", 'anything we need to order again', 'which pieces should we buy more of', 'items with very little quantity left', 'what is finishing soon', 'stock kam ho gaya kis cheez ka', 'refill list', 'running low on what', 'what should I order from the supplier', 'minimum stock alert', 'kya mangwana hai',
        "low stock items", "which items are running out", "what needs reordering", "items below minimum stock", "kya khatam ho raha hai",
        "out of stock items", "show low stock alerts", "reorder list", "stock alerts", "kaunsa maal kam hai", "what should we restock",
        "कौन सा माल खत्म हो रहा है",
    ],
    "metal_rates": [
        "what is today's bhav", 'what rate did we set for gold', 'how much is gold per gram today', '22 carat ka rate', 'silver per gram rate', "what are today's prices", 'sona kitne ka chal raha hai', 'rate card', "what's the fine gold rate", 'per gram price of 24k',
        "what is the gold rate today", "gold rate", "today's rates", "silver rate", "{rkey} rate kya hai", "aaj sone ka bhav kya hai",
        "chandi ka bhav", "current gold price", "what are we selling {purity} at", "rate batao", "today's {cat} price per gram",
        "bhav kya chal raha hai", "what rate is set today", "tell me the metal rates", "सोने का भाव क्या है", "आज का रेट बताओ",
    ],
    "update_rate": [
        'gold rate is now {rate}', 'today 22k is {rate}', 'put {rkey} at {rate}', '{rkey} {rate} update karo', 'rate badal ke {rate} karo', 'new rate {rate} for {rkey}', "please change today's {rkey} to {rate}", '{rkey} rate increase to {rate}', 'reduce {rkey} rate to {rate}',
        "set {rkey} rate to {rate}", "update {rkey} rate {rate}", "change {rkey} rate to {rate}", "make {rkey} rate {rate}",
        "{rkey} rate {rate} kar do", "{rkey} ka bhav {rate} karo", "new {rkey} rate is {rate}", "set today's {rkey} price to {rate}",
        "change silver rate to {rate} and 24k rate to {rate}", "update rates {rkey} {rate}", "{rkey} ka rate {rate} set karo",
        "सोने का भाव {rate} कर दो", "रेट {rate} सेट करो",
    ],
    "customer_info": [
        'pull up the account of {name}', 'what do we know about {name}', "show me {name}'s purchases", 'find {name}', '{name} ka record dikhao', '{name} ka number kya hai', 'look up {phone}', 'who has the number {phone}', 'profile of {name}', 'customer history {name}',
        "who is {name}", "details of {name}", "customer {name}", "show {name}'s account", "tell me about {name}", "details of {phone}",
        "{name} ki details", "{name} ka hisab", "find customer {phone}", "how much has {name} purchased", "{name} ne kitna kharida",
        "open {name} profile", "customer with phone {phone}", "{name} kaun hai", "{name} का हिसाब दिखाओ",
    ],
    "receivables": [
        "which customers haven't paid fully", 'who still has to pay us', 'credit given to customers', 'how much money is pending from people', 'unpaid bills of customers', 'kis kis ne paise nahi diye', 'baaki wale customers', 'collection pending', 'outstanding amount', 'dues list please',
        "who owes us money", "total dues", "pending payments from customers", "udhaar kitna baki hai", "kiska paisa baki hai",
        "outstanding from customers", "receivables", "how much credit is outstanding", "baki paisa kitna hai", "list of customers with dues",
        "how much money is stuck with customers", "customer dues", "udhaar list", "किसका उधार बाकी है", "कितना उधार है",
    ],
    "payables": [
        'how much do we owe the bullion dealer', 'who do we have to pay', 'karigar ka payment kitna baki', 'pending bills to pay', 'creditors list', 'money we owe', 'supplier payment pending', 'kisko paise dene hain',
        "how much do we owe suppliers", "supplier dues", "payables", "pending supplier payments", "karigar ko kitna dena hai",
        "how much do we have to pay", "vendor dues", "supplier ko kitna dena baki hai", "unpaid purchase bills", "सप्लायर को कितना देना है",
    ],
    "scheme_status": [
        'who has missed their monthly installment', 'gold saving plan members', 'how much is collected in schemes', 'scheme ki kisht', 'matured schemes', '{name} ki kisht kitni jama hui', 'monthly plan dues', 'kitty members list', 'installments pending', 'schemes due this month',
        "scheme status for {name}", "how many schemes are running", "{name} ki scheme", "gold scheme status", "which schemes matured",
        "scheme installments due this month", "kitni kisht baki hai", "savings scheme report", "{name} ka scheme kitna jama hua",
        "overdue scheme installments", "scheme deposits", "who has a scheme", "kitty status", "scheme members", "स्कीम की किस्त किसकी बाकी है",
    ],
    "order_status": [
        'is the chain sent to the karigar back yet', 'what is with the karigar right now', "when will {name}'s order be ready", 'repairs pending delivery', 'which job work is late', 'orders due this week', 'customer orders not delivered', 'karigar se kya aana baki hai', 'repair ready hua kya', 'order kab tak ready hoga', 'status of order', 'made to order pieces',
        "which repairs are ready for pickup", "repair status", "orders for {name}", "pending repairs", "karigar ke paas kya hai",
        "custom orders status", "overdue repairs", "{name} ka order ready hai kya", "which orders are late", "repairs in workshop",
        "orders ready for delivery", "show open orders", "{name} ki repair", "mera order kab tak ayega", "रिपेयर तैयार है क्या",
        "कौन से ऑर्डर पेंडिंग हैं",
    ],
    "gst_summary": [
        'how much tax will we pay the government this month', 'gst liability', 'gst return numbers', 'tax to deposit', 'gst ka hisab', 'input credit available', 'cgst sgst total', 'gst filing summary',
        "gst payable this month", "how much gst do we owe", "gst for {month}", "tax liability", "gstr 3b summary", "kitna tax bharna hai",
        "gst report", "input tax credit", "output gst this month", "gst kitna hua", "जीएसटी कितना भरना है",
    ],
    "profit_loss": [
        'did we make money {period}', 'earnings after expenses', 'kitna fayda hua', 'net income {period}', 'are we profitable', 'profit margin', 'how much did we earn {period}', 'munafa batao',
        "profit {period}", "how much profit did we make {period}", "p and l", "profit and loss statement", "munafa kitna hua",
        "{period} kitni kamai hui", "net profit", "are we in loss", "what is our margin {period}", "{period} ka profit", "कितना मुनाफा हुआ",
    ],
    "expenses_summary": [
        'what did the shop spend on bills and salaries', 'total spending {period}', 'kharche kitne hue', 'expense list', 'where did the money go {period}', 'rent salary bijli ka kharcha', 'costs {period}',
        "expenses {period}", "how much did we spend {period}", "kharcha kitna hua", "shop expenses", "{period} ke kharche",
        "expense report", "what did we spend on {period}", "rent and salary expenses", "खर्चा कितना हुआ",
    ],
    "old_gold_stock": [
        'kitna purana sona melting ke liye pada hai', 'old ornaments bought from customers', 'gold waiting for refinery', 'exchange mein aaya sona', 'scrap stock', 'old silver lying with us', 'melting gold stock',
        "old gold in stock", "how much old gold do we have", "purana sona kitna hai", "old silver stock", "scrap gold",
        "urd purchases", "old gold for melting", "exchange gold collected", "पुराना सोना कितना है",
    ],
    "top_selling": [
        'which type of jewellery is most popular', 'what customers buy the most', 'hot selling designs', 'top 5 items', 'sabse zyada kya bika {period}', 'which category sells best', 'popular items {period}', 'most demanded {item}',
        "best selling items {period}", "what sells the most", "top selling products", "fast moving items", "sabse zyada kya bikta hai",
        "most sold {item}", "best seller {period}", "which designs are popular", "top products this month", "सबसे ज्यादा क्या बिका",
    ],
    "invoice_lookup": [
        'pull up bill {inv}', 'details of invoice {inv}', 'bill no {inv} dikhao', 'invoice {inv} check karo', 'what was in bill {inv}',
        "invoice {inv}", "bill number {inv}", "show invoice {inv}", "find bill {inv}", "open bill {inv}", "invoice no {inv} details",
        "bill {inv} ka status", "was invoice {inv} paid", "बिल नंबर {inv} दिखाओ",
    ],
    "approvals_pending": [
        'what jewellery have customers taken home to try', 'items given on approval', 'approval pe gaya maal', 'unreturned approval pieces', 'who took jewellery home to show family', 'approval ka maal wapas aaya kya',
        "pieces on approval", "pending approvals", "what is out on approval", "approval notes pending", "kiske paas approval pe maal hai",
        "approval items not returned", "open approval notes", "अप्रूवल पर कौन सा माल है",
    ],
    "navigate": [
        'show me the {page} section', '{page} par jao', 'I want to see {page}', 'bring up {page}', '{page} dikhao screen',
        "open {page}", "go to {page}", "take me to {page}", "open the {page} page", "{page} kholo", "show the {page} screen",
        "navigate to {page}", "{page} page pe le chalo", "switch to {page}", "{page} खोलो",
    ],
    "greeting": [
        'good evening', 'hey there', 'what can you tell me', 'how do I use you', 'what questions can I ask', 'hello invento', 'thanks a lot', 'great thank you',
        "hello", "hi", "hey invento", "namaste", "good morning", "thank you", "thanks", "what can you do", "help", "how can you help me",
        "who are you", "ok", "shukriya", "dhanyavad", "नमस्ते", "धन्यवाद", "tum kya kar sakte ho",
    ],
    "out_of_scope": [
        'who will win the election', "what's the score", 'tell me a story', 'how old are you', 'what time is it in london', 'recommend a restaurant', 'which phone should I buy', 'what is love', 'write an email to my boss', 'how to cook biryani', 'stock market today', 'sensex kitna hai', 'petrol ka rate kya hai', 'train kab aayegi', 'horoscope for today', 'who is the richest man', 'dollar rate today', 'ipl schedule', 'news headlines', 'chutkula sunao',
        "tell me a joke", "what is the weather today", "who won the cricket match", "play a song", "what is the capital of france",
        "book a cab", "set an alarm for 6 am", "how are you feeling", "what's the news", "who is the prime minister", "translate hello to french",
        "order pizza", "what is two plus two", "recite a poem", "call my wife", "remind me to buy milk", "what is the meaning of life",
        "how tall is mount everest", "movie recommendations", "tell me about bitcoin", "open youtube", "send a whatsapp to ramesh",
        "shayari sunao", "aaj match kaun jeeta", "mausam kaisa hai", "gaana bajao", "koi joke sunao", "मौसम कैसा है", "गाना बजाओ",
    ],
}

WAKE = ["", "", "", "hey invento ", "invento ", "ok invento ", "hi invento ", "hey inventory ", "hey inventor "]
PREFIX = ["", "", "", "please ", "can you tell me ", "tell me ", "zara ", "bhai ", "mujhe batao ", "quickly ", "I want to know "]
SUFFIX = ["", "", "", " please", " batao", " jaldi", " na", "?", " bhai", " ji"]


def _fill(template: str, rng: random.Random) -> str:
    out = template
    for key, values in SLOTS.items():
        while "{" + key + "}" in out:
            out = out.replace("{" + key + "}", rng.choice(values), 1)
    return out


SYNONYMS = [
    ("how much", ["kitna", "what is the amount of", "how much"]), ("show", ["show", "dikhao", "display", "give me"]),
    ("tell me", ["tell me", "batao", "let me know"]), ("today", ["today", "aaj"]), ("money", ["money", "paisa", "amount"]),
    ("customers", ["customers", "grahak", "clients"]), ("what is", ["what is", "what's", "kya hai"]),
]


def _noise(text: str, rng: random.Random) -> str:
    for src, choices in SYNONYMS:
        if src in text and rng.random() < 0.3:
            text = text.replace(src, rng.choice(choices), 1)
    words = text.split()
    # drop a word (speech recognisers miss short words)
    if len(words) > 4 and rng.random() < 0.15:
        words.pop(rng.randrange(len(words)))
    # typo: delete or swap a character in one word
    if rng.random() < 0.2:
        i = rng.randrange(len(words))
        w = words[i]
        if len(w) > 4:
            j = rng.randrange(1, len(w) - 1)
            words[i] = w[:j] + w[j + 1:] if rng.random() < 0.5 else w[:j] + w[j + 1] + w[j] + w[j + 2:]
    return " ".join(words)


def generate(per_intent: int = 320, seed: int = 7):
    """Return (texts, labels, template_ids). template_ids let us split by template for validation."""
    rng = random.Random(seed)
    texts, labels, groups = [], [], []
    for intent in INTENTS:
        templates = T[intent]
        for n in range(per_intent):
            t_idx = n % len(templates)
            base = _fill(templates[t_idx], rng)
            if intent not in ("greeting",):
                base = rng.choice(WAKE) + rng.choice(PREFIX) + base + rng.choice(SUFFIX)
            texts.append(_noise(base, rng).strip())
            labels.append(intent)
            groups.append(f"{intent}:{t_idx}")
    return texts, labels, groups


# Hand-written evaluation phrases — different wording from the templates above.
HELD_OUT = [
    ("Hey InVenTO show me the cash in hand we have", "cash_position"),
    ("how much physical cash is sitting in the counter right now", "cash_position"),
    ("galle mein abhi kitne rupaye hain", "cash_position"),
    ("paisa kitna hai dukaan mein", "cash_position"),
    ("hey invento what were todays sales", "sales_summary"),
    ("aaj ki bikri kitni hui", "sales_summary"),
    ("give me yesterday's total billing", "sales_summary"),
    ("how was business last week", "sales_summary"),
    ("is mahine ka total sale kitna gaya", "sales_summary"),
    ("how much gold stock do we have", "stock_summary"),
    ("what's the total weight of silver on the shelves", "stock_summary"),
    ("inventory ki total value kya hai", "stock_summary"),
    ("show me gold bangles under 1 lakh", "search_items"),
    ("22k chains above 10 grams", "search_items"),
    ("do we have any diamond rings", "search_items"),
    ("a lady wants light earrings below 30 thousand, what do we have", "search_items"),
    ("mangalsutra dikhao 2 lakh tak", "search_items"),
    ("which products are almost finished", "low_stock"),
    ("anything we need to order again", "low_stock"),
    ("what is the gold rate today", "metal_rates"),
    ("aaj sone ka bhav kya hai", "metal_rates"),
    ("what price per gram are we charging for 22 carat", "metal_rates"),
    ("set 22 carat rate to 7100", "update_rate"),
    ("change silver rate to 96 and 24k rate to 7700", "update_rate"),
    ("aaj ka 22 carat 7150 kar do", "update_rate"),
    ("who is Rakesh Agrawal", "customer_info"),
    ("details of 9425011111", "customer_info"),
    ("pull up the account of Priya Mehta", "customer_info"),
    ("who owes us money", "receivables"),
    ("udhaar kitna baki hai", "receivables"),
    ("which customers haven't paid fully", "receivables"),
    ("how much do we owe suppliers", "payables"),
    ("bullion dealer ka kitna payment pending hai", "payables"),
    ("which repairs are ready for pickup", "order_status"),
    ("orders for Asha Verma", "order_status"),
    ("is the chain sent to the karigar back yet", "order_status"),
    ("scheme status for Asha Verma", "scheme_status"),
    ("how many schemes are running", "scheme_status"),
    ("who has missed their monthly installment", "scheme_status"),
    ("gst payable this month", "gst_summary"),
    ("how much tax will we pay the government this month", "gst_summary"),
    ("profit this month", "profit_loss"),
    ("did we make money last month", "profit_loss"),
    ("expenses this week", "expenses_summary"),
    ("what did the shop spend on bills and salaries", "expenses_summary"),
    ("old gold in stock", "old_gold_stock"),
    ("kitna purana sona melting ke liye pada hai", "old_gold_stock"),
    ("best selling items this month", "top_selling"),
    ("which type of jewellery is most popular", "top_selling"),
    ("invoice 12", "invoice_lookup"),
    ("pull up bill SGV/2026-27/0003", "invoice_lookup"),
    ("pieces on approval", "approvals_pending"),
    ("what jewellery have customers taken home to try", "approvals_pending"),
    ("open billing", "navigate"),
    ("go to schemes page", "navigate"),
    ("reports kholo", "navigate"),
    ("namaste invento", "greeting"),
    ("thank you so much", "greeting"),
    ("what all can you help with", "greeting"),
    ("tell me a joke about karats", "out_of_scope"),
    ("who will win the election", "out_of_scope"),
    ("play some music", "out_of_scope"),
    ("आज कितनी बिक्री हुई", "sales_summary"),
    ("सोने का आज का रेट क्या है", "metal_rates"),
    ("उधार किसका बाकी है", "receivables"),
    ("गल्ले में कितना कैश है", "cash_position"),
]

# Written after the training data was finalised and never used to tune it — the honest test.
FRESH_TEST = [
    ("invento how much rokda do we have", "cash_position"),
    ("abhi galle ka total kya hai", "cash_position"),
    ("what's in the bank account", "cash_position"),
    ("kitni sale hui aaj tak is mahine", "sales_summary"),
    ("give me the sales for the past week", "sales_summary"),
    ("how many bills did sonu make today", "sales_summary"),
    ("what was the business on friday", "sales_summary"),
    ("how much platinum do we have", "stock_summary"),
    ("total stock value at today's rate", "stock_summary"),
    ("chandi ka kitna maal pada hai", "stock_summary"),
    ("I need a gold pendant for 40 thousand", "search_items"),
    ("koi halka mangalsutra hai 5 gram ke andar", "search_items"),
    ("show earrings in 18 carat", "search_items"),
    ("which items have quantity below minimum", "low_stock"),
    ("what should we reorder this week", "low_stock"),
    ("24 carat ka aaj ka rate kya rakha hai", "metal_rates"),
    ("how much are we charging for silver today", "metal_rates"),
    ("make the silver rate 98", "update_rate"),
    ("gold 22 carat ka rate 7200 karo", "update_rate"),
    ("find the customer Meena Soni", "customer_info"),
    ("9893012345 kiska number hai", "customer_info"),
    ("how much is outstanding from all customers", "receivables"),
    ("which clients still owe money", "receivables"),
    ("what do we owe to Indore bullion", "payables"),
    ("total amount to be paid to vendors", "payables"),
    ("how many gold scheme members do we have", "scheme_status"),
    ("Pooja ki scheme kab mature hogi", "scheme_status"),
    ("is Rakesh's ring repair done", "order_status"),
    ("kaunse repair aaj deliver karne hain", "order_status"),
    ("what is our gst for august", "gst_summary"),
    ("tax payable to government", "gst_summary"),
    ("how much did we make after all costs this month", "profit_loss"),
    ("is saal ka profit kitna hai", "profit_loss"),
    ("how much went on electricity and rent", "expenses_summary"),
    ("is hafte kitna kharcha hua", "expenses_summary"),
    ("how much scrap gold is waiting", "old_gold_stock"),
    ("purani chandi kitni hai", "old_gold_stock"),
    ("what sold best in diwali week", "top_selling"),
    ("top selling rings", "top_selling"),
    ("check invoice 0021", "invoice_lookup"),
    ("bill number 88 ka total", "invoice_lookup"),
    ("which customers have jewellery on approval", "approvals_pending"),
    ("approval notes open hain kya", "approvals_pending"),
    ("open the customers screen", "navigate"),
    ("gold scheme page kholo", "navigate"),
    ("good morning invento", "greeting"),
    ("what are you able to do", "greeting"),
    ("what's the weather in indore", "out_of_scope"),
    ("sing a song for me", "out_of_scope"),
    ("who is the best cricketer", "out_of_scope"),
    ("आज का कैश बताओ", "cash_position"),
    ("इस महीने की बिक्री", "sales_summary"),
    ("चांदी का भाव क्या है", "metal_rates"),
    ("कौन सा रिपेयर तैयार है", "order_status"),
]
