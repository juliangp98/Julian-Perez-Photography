// The hard-coded `services` catalog. Imports only pure modules (no React,
// Next, or Sanity client) so `scripts/seed-sanity.ts` can load it under tsx.
// The server reads Studio's services through `@/lib/content`, and what runs in
// the browser is handed the names it needs by its page.

import type { PortfolioCategory, ServiceCategory } from "./types";
import { FILM_SERVICE, owes } from "./deliveries";
import { shownFilms } from "./film-view";
import { titleCaseSlug } from "./labels";
import { SERVICE_NOUNS } from "./service-nouns";
import { SITE_URL } from "./site-settings-data";
import { outfitAnswer } from "./what-to-wear";

// What a rented studio covers, said once for every service that offers it.
const STUDIO_RENTAL =
  "Covers a rented studio for your session plus an hour to set up and take down. I book it once your retainer is in. If the date changes, you pay whatever the studio doesn't refund.";

export const services: ServiceCategory[] = [
  // ==========================================================================
  // 1. WEDDINGS & COUPLES
  // ==========================================================================
  {
    slug: "weddings",
    noun: SERVICE_NOUNS.weddings,
    umbrella: "weddings-couples",
    title: "Weddings",
    tagline: "Your whole day, told honestly.",
    description:
      "Full wedding-day coverage across the DMV, built around your story.",
    intro: [
      "A wedding is more than the ceremony. It's the quiet wait before the \u201CI do\u201D, the noise of the dance floor, and everything in between.",
      "I keep things relaxed. I'll give gentle direction for portraits and family photos, but most of my time goes to real reactions and the unscripted moments between people.",
      "I try to be easy company and a quiet observer. For most of the day I stay in the background and photograph what happens.",
      "Your job is to be present and celebrate. My job is to handle the rest and keep the day calm.",
      "I can photograph your engagement session too, so we know each other well before the wedding.",
    ],
    guides: [
      {
        question: "Want an engagement session too?",
        line: "Silver, Premium and Platinum include one. See what each session covers.",
        service: "engagements-couples",
      },
      {
        question: "Renewing your vows?",
        line: "There's a package for vow renewals and anniversaries, with the same approach on a smaller scale.",
        package: "Vow Renewal & Anniversary",
      },
      {
        question: "Want a wedding film too?",
        line: "Films can go with any photo package, under one contract.",
        service: "wedding-films",
      },
    ],
    packagesNote:
      "Every package comes with a private online gallery, a full print release and a 72-hour sneak peek. I can also put together a custom one.",
    packages: [
      {
        name: "Platinum",
        tagline: "Everything in Premium, plus film photos, a longer session and a 2-week gallery",
        price: "$4,200",
        duration: "Full day (prep → sendoff)",
        inclusions: [
          "500+ edited photos",
          "Second shooter included",
          "Wedding photo album included",
          "2-hour engagement session included",
          "Film photos included",
          "Full gallery in 2 weeks, with film scans to follow",
          "25-photo sneak peek within 72 hours",
        ],
      },
      {
        name: "Premium",
        tagline: "A full day with a second shooter, an engagement session and an album",
        price: "$3,700",
        duration: "Full day (prep → sendoff)",
        featured: true,
        inclusions: [
          "500+ edited photos",
          "Second shooter included",
          "45-minute engagement session included",
          "Wedding photo album included",
          "20-photo sneak peek within 72 hours",
        ],
      },
      {
        name: "Silver",
        tagline: "A full day with a second shooter and an engagement session",
        price: "$3,200",
        duration: "Full day + formal group portraits",
        inclusions: [
          "400+ edited photos",
          "Second shooter included",
          "45-minute engagement session included",
          "15-photo sneak peek within 72 hours",
        ],
      },
      {
        name: "Essentials",
        tagline: "Prep, the ceremony and the key reception moments",
        price: "$2,500",
        duration: "Prep, ceremony, key reception events (up to 6 hours)",
        inclusions: [
          "300+ edited photos",
          "Optional second photographer add-on",
          "10-photo sneak peek within 72 hours",
        ],
      },
      {
        name: "Mini",
        tagline: "Elopements, civil ceremonies, and intimate ceremonies",
        price: "$900",
        duration: "Ceremony + portraits + newlywed shots (up to 90 minutes)",
        inclusions: [
          "100+ edited photos",
          "Solo photographer",
          "Sneak peek within 72 hours",
        ],
      },
      {
        name: "Vow Renewal & Anniversary",
        tagline: "A second 'I do' or a milestone anniversary, fully covered",
        price: "$1,600",
        duration: "Ceremony + portraits + reception (up to 4 hours)",
        inclusions: [
          "Ceremony or vow-renewal coverage",
          "Couple + family portraits",
          "Reception or celebration dinner",
          "150+ edited photos",
          "10-photo sneak peek within 72 hours",
          "Online gallery with print release",
        ],
      },
    ],
    addOns: [
      { name: "Additional hour of coverage", price: "$350" },
      { name: "Second shooter (Essentials only)", price: "$500" },
      { name: "Rehearsal dinner coverage (2 hours)", price: "$600" },
      { name: "Film photography (when not included)", price: "$200" },
      { name: "Rush gallery delivery (2 weeks)", price: "$350" },
      { name: "Premium linen wedding album", price: "$700" },
    ],
    pricingNote:
      "Traveling outside the DMV? Reach out for a custom quote on destination and multi-day weddings.",
    faqs: [
      {
        question:
          "How much does wedding photography cost in Northern Virginia?",
        answer:
          "My wedding packages range from $2,500 to $4,200 depending on coverage length and extras like a second shooter or album. I also offer a $900 elopement package and a $1,600 vow renewal option. Every package includes a private gallery, full print release, and a 72-hour sneak peek.",
      },
      {
        question: "Do you include a second photographer for weddings?",
        answer:
          "Yes. A second shooter is included with the Silver ($3,200), Premium ($3,700), and Platinum ($4,200) packages. For the Essentials package, you can add one for $500.",
      },
      {
        question: "How long until we get our wedding photos back?",
        answer:
          "You'll receive a sneak peek of 10-25 photos within 72 hours of your wedding day. The full gallery is typically delivered within a few weeks, or you can add rush delivery for $350 to get it in two weeks. Platinum includes the two-week gallery.",
      },
      {
        question:
          "Do you travel for weddings outside the DC / Maryland / Virginia area?",
        answer:
          "Yes. I'm based in Northern Virginia and cover the entire DMV at no extra charge. For destination weddings further out, reach out and I'll put together a custom quote that includes travel.",
      },
      {
        question:
          "Can I add an engagement session to my wedding package?",
        answer:
          "Engagement sessions are already included with Silver, Premium, and Platinum wedding packages at no additional cost. If you're booking the Essentials package, you can add a standalone engagement session from the Engagements & Couples page.",
      },
    ],
  },
  {
    slug: "engagements-couples",
    noun: SERVICE_NOUNS["engagements-couples"],
    umbrella: "weddings-couples",
    title: "Engagements & Couples",
    tagline: "A relaxed session to celebrate the two of you.",
    description:
      "Engagement, anniversary, and couples sessions across the DMV. Included with most wedding packages.",
    intro: [
      "An engagement or couples session is a chance to get to know each other before the big day. Or it's a celebration of the two of you, no big day required. It's a low-pressure afternoon that doubles as a rehearsal. You practice being photographed, I learn how you are together, and you get photos of the version of yourselves you want to remember.",
      "Just married? Just got engaged? Five years in and overdue for new wall art? Anniversaries, dating-app refreshes and save-the-dates all fit here. Come as yourselves and wear what you'd want to be remembered in. The session should feel like a long walk together, with a camera quietly tagging along.",
      "Warming up for the wedding, marking a milestone or planning a surprise proposal? Pick the session below that fits.",
    ],
    guides: [
      {
        question: "Booking a wedding?",
        line: "Silver, Premium and Platinum wedding packages include an engagement session.",
        service: "weddings",
      },
      {
        question: "Did I photograph your proposal?",
        line: "You get $100 off a wedding package of Essentials or higher booked within 12 months, or $350 off if you had the Proposal + Engagement bundle and your wedding package already includes an engagement session.",
        service: "weddings",
      },
    ],
    packages: [
      {
        name: "Premium",
        tagline: "A full afternoon with room to breathe",
        price: "$550",
        duration: "2 hours",
        featured: true,
        inclusions: [
          "100+ edited photos",
          "Multiple outfits and locations",
          "Prints included",
        ],
      },
      {
        name: "Surprise Proposal",
        tagline: "I'll be hiding in the bushes. Happy to coordinate.",
        price: "$450",
        duration: "1 hour",
        inclusions: [
          "50+ edited photos",
          "Discreet coverage of the moment itself",
          "Portrait session right after the yes",
          "Prints included",
        ],
      },
      {
        name: "Essentials",
        tagline: "One location, one look, zero fuss",
        price: "$350",
        duration: "45 minutes",
        inclusions: ["40+ edited photos", "One location"],
      },
    ],
    addOns: [
      { name: "Extra 30 minutes of coverage", price: "$100" },
      { name: "Additional location (within 10 mi)", price: "$50" },
      { name: "Rush gallery delivery (48 hours)", price: "$100" },
      { name: "Film roll add-on", price: "$100" },
      { name: "Print package (5 × 8×10)", price: "$100" },
    ],
    faqs: [
      {
        question:
          "How much do engagement photos cost in the DC area?",
        answer:
          "Engagement sessions start at $350 for a 45-minute session and go up to $550 for a 2-hour Premium session with multiple outfits and locations. If you're also booking a wedding package at the Silver level or above, an engagement session is included at no extra cost.",
      },
      {
        question:
          "Can you photograph a surprise proposal in Washington DC?",
        answer:
          "Yes. I offer a dedicated Surprise Proposal package for $450. I'll coordinate timing and positioning with you ahead of time, stay hidden until the moment happens, and then transition into a portrait session right after the yes. With an Essentials engagement session as well, the Proposal + Engagement bundle is $700.",
      },
      {
        question:
          "What's the best time of year for engagement photos in Northern Virginia?",
        answer:
          "Golden hour in spring and fall is hard to beat in the DMV. The light is warm and the crowds thin out in the evening. That said, every season has something going for it. I'll help you pick a location and time that works for the look you want.",
      },
      {
        question:
          "Is an engagement session included with wedding packages?",
        answer:
          "Yes. Engagement sessions are included with the Silver ($3,200), Premium ($3,700), and Platinum ($4,200) wedding packages. It's a good way for us to get comfortable working together before the big day.",
      },
      {
        question:
          "You photographed our proposal. Is there anything off our wedding photography?",
        answer:
          "Yes, $100 off a wedding package of Essentials or higher, when you book it within 12 months. If you had the Proposal + Engagement bundle and your wedding package already includes an engagement session, it's $350 off instead.",
      },
    ],
  },

  // ==========================================================================
  // 2. FAMILY & LIFE EVENTS
  // ==========================================================================
  {
    slug: "maternity",
    noun: SERVICE_NOUNS.maternity,
    umbrella: "family-life",
    title: "Maternity",
    tagline: "Relaxed sessions, paced around how you feel.",
    description:
      "Maternity sessions outdoors or at home, planned around your comfort.",
    intro: [
      "Maternity sessions should feel peaceful, not performative. I plan around how you're actually feeling that week: comfortable locations, relaxed pacing, and as many breaks as you need. Partner and sibling shots are always included at no extra cost.",
      "I'll scout locations with shade and easy access. The goal is photos that look like a quiet love letter to the three, four, or five of you.",
      "The packages below range from a short portrait session to two hours across two locations. Choose the one that fits how much you want covered. If you'd like a studio, I can rent one as an add-on.",
    ],
    guides: [
      {
        question: "Planning ahead for the baby?",
        line: "See what the newborn and first-year sessions include.",
        service: "newborn",
      },
      {
        question: "Throwing a baby shower or gender reveal?",
        line: "Those have their own coverage and prices.",
        service: "family-celebrations",
      },
    ],
    packages: [
      {
        name: "Premium",
        tagline: "Two locations, with time for as many looks as you like",
        price: "$900",
        duration: "2 hours",
        inclusions: [
          "2 locations, outdoors or at home",
          "Unlimited outfit changes",
          "100+ edited photos",
          "Partner and sibling shots included",
          "Prints included",
        ],
      },
      {
        name: "Signature",
        tagline: "The standard experience with room to tell a full story",
        price: "$600",
        duration: "90 minutes",
        featured: true,
        inclusions: [
          "1–2 locations",
          "2 outfits",
          "75+ edited photos",
          "Partner and sibling shots included",
          "Sneak peek within 72 hours",
          "Online gallery with print release",
        ],
      },
      {
        name: "Essentials",
        tagline: "A gentle, focused session in one location",
        price: "$400",
        duration: "45 minutes",
        inclusions: [
          "1 location",
          "1 outfit",
          "40+ edited photos",
          "Partner included",
          "Online gallery with print release",
        ],
      },
    ],
    addOns: [
      { name: "Extra 30 minutes of coverage", price: "$100" },
      { name: "Additional location (within 10 mi)", price: "$50" },
      { name: "Print package (5 × 8×10)", price: "$100" },
      { name: "Rush gallery delivery (72 hours)", price: "$100" },
      { name: "Studio rental (sessions up to 1 hour)", price: "$250", description: STUDIO_RENTAL },
      { name: "Studio rental (sessions up to 2 hours)", price: "$350", description: STUDIO_RENTAL },
    ],
    faqs: [
      {
        question:
          "How much does a maternity photo session cost in Northern Virginia?",
        answer:
          "Maternity sessions range from $400 for a 45-minute Essentials session to $900 for the Premium package, which includes two locations and unlimited outfit changes. The most popular option is the Signature at $600 for 90 minutes.",
      },
      {
        question:
          "When should I schedule my maternity session?",
        answer:
          "Most moms book between 28 and 34 weeks, but there's no strict rule. We'll plan around how you're feeling. I keep the pacing relaxed with plenty of breaks, and I'm happy to reschedule if the timing shifts.",
      },
      {
        question:
          "Can my partner and kids be in the maternity photos?",
        answer:
          "Yes. Partner and sibling shots are always included at no extra charge, no matter which package you choose. The more the merrier.",
      },
      {
        question:
          "What should I wear for a maternity session?",
        answer: outfitAnswer("maternity"),
      },
      {
        question:
          "Can I bundle maternity and newborn sessions together?",
        answer:
          "Yes. Maternity + Newborn is $1,200: a Signature maternity session and a Newborn In-Home session. Maternity + First Year is $1,800: a Signature maternity session and the whole First Year Bundle, so everything from bump to first birthday is shot in one consistent style.",
      },
    ],
  },
  {
    slug: "newborn",
    noun: SERVICE_NOUNS.newborn,
    umbrella: "family-life",
    title: "Newborn & First Year",
    tagline: "The tiny days, the big year.",
    description:
      "In-home newborn sessions and first-year milestone bundles across the DMV.",
    intro: [
      "Newborn sessions are quiet, slow, and built entirely around the baby. I shoot in your home so the baby stays in their own space and you don't have to pack the world into a diaper bag. I use natural light and simple wraps, and we take plenty of feeding and snuggle breaks.",
      "If you want more than the first weeks, the First Year Bundle covers the newborn session, a 6-month sitter session and the 1-year cake-smash. All three are edited in the same style, so by the end of year one they look like a series, not three random shoots.",
      "Sibling and parent shots are always welcome. Pick the package that fits where you are.",
    ],
    guides: [
      {
        question: "Expecting?",
        line: "Maternity photos have their own page.",
        service: "maternity",
      },
      {
        question: "Marking the 1st birthday with a full party?",
        line: "There's event coverage built for it, instead of a cake smash.",
        service: "family-celebrations",
      },
    ],
    packages: [
      {
        name: "First Year Bundle",
        tagline: "Three sessions across the first year: newborn, 6mo, 1yr",
        price: "$1,400",
        duration: "3 sessions",
        featured: true,
        inclusions: [
          "Newborn in-home session (2 hours)",
          "6-month sitter session (45 minutes)",
          "1-year cake-smash session (60 minutes)",
          "60+ edited photos per session",
          "Cohesive editing across all three",
          "Sibling + parent shots included",
          "Prints included",
        ],
      },
      {
        name: "Newborn In-Home",
        tagline: "A slow, quiet morning in your space",
        price: "$700",
        duration: "2 hours",
        inclusions: [
          "Posed and lifestyle frames",
          "60+ edited photos",
          "Sibling + parent shots included",
          "Wraps and accessories for baby included",
          "Online gallery with print release",
        ],
      },
      {
        name: "Cake Smash",
        tagline: "A first-birthday session with a cake to destroy",
        price: "$450",
        duration: "60 minutes",
        inclusions: [
          "1 location (in-home or outdoor)",
          "60+ edited photos",
          "You bring the cake, the outfit and any decorations",
          "Online gallery with print release",
        ],
      },
      {
        name: "Milestone Mini",
        tagline: "A standalone sitter (6mo) or 1-year session, without the cake",
        price: "$350",
        duration: "45 minutes",
        inclusions: [
          "1 location (in-home or outdoor)",
          "40+ edited photos",
          "Online gallery with print release",
        ],
      },
    ],
    addOns: [
      { name: "Extended in-home session (+30 minutes)", price: "$100" },
      { name: "Hand-tied newborn wrap (yours to keep)", price: "$50" },
      { name: "Rush gallery delivery (72 hours)", price: "$100" },
      { name: "Print package (10 × 5×7)", price: "$100" },
    ],
    pricingNote:
      "The First Year Bundle is interest-free over three payments, one at each session: $500, $450 and $450.",
    faqs: [
      {
        question:
          "How much does newborn photography cost in the DMV area?",
        answer:
          "A standalone in-home newborn session is $700 for 2 hours. If you'd like to capture the whole first year, the First Year Bundle is $1,400 and includes three sessions (newborn, 6-month, and 1-year cake smash), with interest-free payments split across each session. A Cake Smash on its own is $450, and a Milestone Mini is $350.",
      },
      {
        question:
          "Do you come to our home for newborn photos?",
        answer:
          "Yes. All newborn sessions are in-home so your baby stays comfortable in their own space. I use natural light from your windows and bring simple wraps and accessories for the baby. No packing up the diaper bag required.",
      },
      {
        question:
          "When should we schedule a newborn photo session?",
        answer:
          "The sweet spot is within the first two weeks, when babies are sleepiest and most curl-able. That said, I keep sessions slow and flexible with plenty of feeding and snuggle breaks, so don't stress about hitting an exact window.",
      },
      {
        question:
          "What is the First Year Bundle and how does the payment plan work?",
        answer:
          "The First Year Bundle ($1,400) covers three sessions across your baby's first year: newborn, 6-month sitter, and 1-year cake smash. It's split into three interest-free payments, one at each session ($500, $450 and $450), so you're never paying for the whole thing up front.",
      },
    ],
  },
  {
    slug: "family-portraits",
    noun: SERVICE_NOUNS["family-portraits"],
    umbrella: "family-life",
    title: "Family Portraits",
    tagline: "The people who make home feel like home.",
    description:
      "Posed and candid portrait sessions for families across the DMV.",
    intro: [
      "Family portrait sessions are part documentary, part orchestrated. I'll help organize the big group shots everyone will want printed, and then step back so the kids can be kids and the grown-ups can actually enjoy themselves.",
      "These work for annual family photos, holiday cards, extended-family shoots when everyone's finally in town, or just because the last set of photos has the wrong people in it. I'll help you pick a location and pace the session so even the smallest humans don't melt down.",
      "Pick the size and style of session below that fits how your family actually shows up.",
    ],
    guides: [
      {
        question: "Throwing a birthday, reunion or milestone party?",
        line: "I cover those as they happen, documentary style.",
        service: "family-celebrations",
      },
    ],
    packages: [
      {
        name: "Premium",
        tagline: "Two outfits, up to two locations, and a sneak peek",
        price: "$700",
        duration: "90 minutes",
        inclusions: [
          "Up to 15 people",
          "2 outfits",
          "1–2 locations",
          "75+ edited photos",
          "Planning call",
          "Sneak peek within 72 hours",
          "Online gallery with print release",
        ],
      },
      {
        name: "Signature",
        tagline: "The standard family portrait experience",
        price: "$500",
        duration: "60 minutes",
        featured: true,
        inclusions: [
          "Up to 10 people",
          "1 outfit",
          "1 location",
          "50+ edited photos",
          "Posed group shots + candids",
          "Online gallery with print release",
        ],
      },
      {
        name: "Mini",
        tagline: "A short session for just the immediate family",
        price: "$300",
        duration: "30 minutes",
        inclusions: [
          "Up to 6 people",
          "1 location",
          "25+ edited photos",
          "Online gallery with print release",
        ],
      },
    ],
    addOns: [
      { name: "Extra 30 minutes of coverage", price: "$100" },
      { name: "Additional location (within 5 mi)", price: "$50" },
      { name: "Group of 15+ (extended family)", price: "$100" },
      { name: "Holiday card design (digital file)", price: "$50" },
      { name: "Print package (5 × 8×10)", price: "$100" },
    ],
    faqs: [
      {
        question:
          "How much do family photos cost in Northern Virginia?",
        answer:
          "Family portrait sessions start at $300 for a 30-minute mini (up to 6 people) and go up to $700 for a 90-minute Premium session that covers up to 15 people with multiple outfits and locations. The most popular is the Signature at $500 for 60 minutes. The Family Twice a Year bundle is two of them within 18 months for $900.",
      },
      {
        question:
          "What should we wear for a family photo session?",
        answer: outfitAnswer("family-portraits"),
      },
      {
        question:
          "Can you handle a large extended family group?",
        answer:
          "Yes. The Premium package covers up to 15 people, and for groups larger than that I offer an extended family add-on for $100. I'll organize the group shots efficiently so nobody's standing around too long.",
      },
      {
        question:
          "Do you offer holiday card photo sessions in the DC area?",
        answer:
          "Yes. Any family session can double as your holiday card shoot. I also offer a $50 holiday card design add-on so you get a ready-to-print digital file along with your gallery.",
      },
    ],
  },
  {
    slug: "family-celebrations",
    noun: SERVICE_NOUNS["family-celebrations"],
    umbrella: "family-life",
    title: "Family Celebrations",
    tagline: "Birthdays, reunions, and the ones you'll want to remember.",
    description:
      "Documentary coverage for 1st birthdays, baby showers, gender reveals, reunions, and milestone family parties.",
    intro: [
      "I photograph family celebrations the way I photograph weddings. A 1st birthday, a baby shower, a gender reveal, a backyard reunion, or a milestone you've waited years to celebrate together: I treat each one like a mini wedding. That means full coverage, gentle direction for the group shots, and the candids that get sent around the family group chat for years.",
      "I'll arrive early enough to get the setup details (cake, decor, table settings) before guests show up, then shift into documentary mode as the party fills out. You get the stress-free version of the event: be present with your people, and I'll handle the rest.",
      "Pick the length of coverage below that fits the gathering, from a two-hour party to a four-hour milestone.",
    ],
    guides: [
      {
        question: "Just want a posed family session?",
        line: "There's one without the full event coverage.",
        service: "family-portraits",
      },
    ],
    packages: [
      {
        name: "Milestone",
        tagline: "Four hours, for groups you rarely get in one place",
        price: "$1,000",
        duration: "4 hours",
        inclusions: [
          "Any group size",
          "Multiple locations",
          "100+ edited photos",
          "Setup + decor detail coverage",
          "Extended candid + posed coverage",
          "Sneak peek within 72 hours",
          "Online gallery with download + print rights",
        ],
      },
      {
        name: "Celebration",
        tagline: "Full event coverage for birthdays, reunions, and parties",
        price: "$750",
        duration: "3 hours",
        featured: true,
        inclusions: [
          "Up to 30 people",
          "Full event documentation",
          "60+ edited photos",
          "Sneak peek within 72 hours",
          "Online gallery with download + print rights",
        ],
      },
      {
        name: "Gathering",
        tagline: "Shorter coverage for intimate parties",
        price: "$500",
        duration: "2 hours",
        inclusions: [
          "Up to 15 people",
          "1 location",
          "40+ edited photos",
          "Posed group shots + candids",
          "Online gallery with download + print rights",
        ],
      },
    ],
    addOns: [
      { name: "Extra hour of coverage", price: "$250" },
      { name: "Additional location (within 10 mi)", price: "$50" },
      { name: "Rush gallery delivery (72 hours)", price: "$100" },
      { name: "Print package (10 × 8×10)", price: "$150" },
      { name: "Same-day social selects (up to 10)", price: "$150" },
    ],
    faqs: [
      {
        question:
          "How much does a birthday party photographer cost in the DC area?",
        answer:
          "Event coverage starts at $500 for 2 hours (up to 15 guests) and goes up to $1,000 for 4 hours of full milestone coverage. The most popular Celebration package is $750 for 3 hours and covers up to 30 people.",
      },
      {
        question:
          "Do you photograph first birthday parties and baby showers?",
        answer:
          "Yes. 1st birthdays, baby showers, gender reveals, and family reunions are exactly what this service is built for. I treat each one like a mini wedding: I arrive early to capture the setup details, then shift to documentary mode once guests arrive.",
      },
      {
        question:
          "Can we get same-day photos for social media?",
        answer:
          "Yes. Same-day social selects (up to 10 edited photos) are available as a $150 add-on, so you can post while the party is still fresh in everyone's mind.",
      },
      {
        question:
          "What's the difference between family celebrations and family portraits?",
        answer:
          "Family portraits are posed and candid sessions focused on your family, like annual photos or holiday cards. Family celebrations are documentary event coverage for parties and gatherings where I'm capturing the whole scene as it unfolds.",
      },
    ],
  },
  {
    slug: "cultural-milestones",
    noun: SERVICE_NOUNS["cultural-milestones"],
    umbrella: "family-life",
    title: "Cultural Milestones",
    tagline: "The day everyone's been waiting for.",
    description:
      "Quinceañeras, Sweet 16s, Bar/Bat Mitzvahs, and cultural milestone celebrations across the DMV.",
    intro: [
      "Quinceañeras, Sweet 16s, Bar and Bat Mitzvahs and debuts happen once. I cover all of it: a pre-event portrait session in the dress or suit, getting-ready moments, the ceremony or church service, formal portraits, and the reception from first dance to the last sparkler.",
      "I work in Spanish or English, and I'm comfortable with traditional ceremonies: the waltz, the changing of the shoes, the doll, the father-daughter dance, the candle-lighting. I'll coordinate with your planner, your church, and your DJ ahead of time so the day runs smoothly.",
      "Pick the level of coverage that fits your celebration, from a standalone portrait session in the dress to full-day documentary coverage.",
    ],
    packages: [
      {
        name: "Full Celebration",
        tagline: "Pre-event portraits + ceremony + reception, end to end",
        price: "$2,400",
        duration: "Full day (8 hours)",
        featured: true,
        inclusions: [
          "Pre-event portrait session (separate day)",
          "Getting-ready coverage",
          "Ceremony / church service",
          "Formal family portraits",
          "Full reception coverage",
          "400+ edited photos",
          "20-photo sneak peek within 72 hours",
          "Online gallery with print release",
        ],
      },
      {
        name: "Reception Coverage",
        tagline: "Ceremony + reception, no pre-event session",
        price: "$1,600",
        duration: "6 hours",
        inclusions: [
          "Ceremony / church service",
          "Formal family portraits",
          "Reception (entrances → first dances → cake)",
          "300+ edited photos",
          "Sneak peek within 72 hours",
          "Online gallery with print release",
        ],
      },
      {
        name: "Pre-Event Portraits",
        tagline: "A standalone session in the dress, suit, or traditional attire",
        price: "$550",
        duration: "90 minutes",
        inclusions: [
          "1–2 locations",
          "Solo + family portraits",
          "50+ edited photos",
          "Sneak peek within 48 hours",
          "Online gallery with print release",
        ],
      },
    ],
    addOns: [
      { name: "Second shooter for full day", price: "$500" },
      { name: "Extra hour of reception coverage", price: "$250" },
      { name: "Custom photo album (linen, 30 pages)", price: "$700" },
      { name: "Same-day edited social selects", price: "$200" },
      { name: "Rush gallery delivery (1 week)", price: "$200" },
    ],
    pricingNote:
      "Bilingual coordination available (English / Spanish). Reach out if your celebration includes traditions I should plan for.",
    faqs: [
      {
        question:
          "How much does a quinceañera photographer cost in Northern Virginia?",
        answer:
          "Full-day quinceañera coverage starts at $2,400 and includes a pre-event portrait session, getting-ready coverage, ceremony, formal portraits, and full reception documentation. If you only need ceremony and reception, the $1,600 package covers 6 hours.",
      },
      {
        question:
          "Do you photograph Bar Mitzvahs and Sweet 16s in the DMV?",
        answer:
          "Yes. Bar and Bat Mitzvahs, Sweet 16s, debuts, and other cultural milestone celebrations are all covered. The same packages and pricing apply, and I'll coordinate with your planner, venue, and DJ ahead of time.",
      },
      {
        question:
          "Do you speak Spanish for quinceañera coordination?",
        answer:
          "Yes. I'm bilingual (English and Spanish) and comfortable coordinating with families, planners, and church staff in either language. I'm also familiar with traditional ceremony elements like the waltz, the changing of the shoes, and the last doll.",
      },
      {
        question:
          "Can I book just a portrait session in the dress without full event coverage?",
        answer:
          "Yes. The Pre-Event Portraits package is $550 for a 90-minute session at 1-2 locations and includes solo and family portraits. No event coverage needed.",
      },
    ],
  },
  {
    slug: "pet",
    noun: SERVICE_NOUNS.pet,
    umbrella: "family-life",
    title: "Pet Photography",
    tagline: "The four-legged member of the family deserves wall art too.",
    description:
      "In-home and outdoor pet portrait sessions across the DMV.",
    intro: [
      "Pets are family, and pet sessions are some of my favorite shoots. I work at the animal's pace, not the other way around. That means plenty of breaks, and photos that show your pet's personality instead of a stiff studio pose.",
      "Sessions work for in-home portraits (ideal for older dogs, cats, or shy pups), outdoor adventures (great for high-energy dogs), or as a family-with-pet add-on. Bring a favorite treat or toy, and I'll bring plenty of patience.",
      "Pick the version below that fits where your pet is most themselves.",
    ],
    packages: [
      {
        name: "Pet + Family",
        tagline: "A full session that includes the humans too",
        price: "$550",
        duration: "75 minutes",
        inclusions: [
          "1 pet + immediate family",
          "1–2 locations (in-home or outdoor)",
          "60+ edited photos",
          "Solo pet portraits + group shots",
          "Online gallery with print release",
        ],
      },
      {
        name: "Outdoor Adventure",
        tagline: "A relaxed walk-and-shoot at your favorite trail or park",
        price: "$400",
        duration: "60 minutes",
        featured: true,
        inclusions: [
          "1 outdoor location",
          "1 pet (additional pets +$50)",
          "50+ edited photos",
          "Action and portrait frames",
          "Online gallery with print release",
        ],
      },
      {
        name: "In-Home",
        tagline: "A quiet session at your pet's most comfortable spot",
        price: "$300",
        duration: "45 minutes",
        inclusions: [
          "Your home, so no travel for your pet",
          "1 pet (additional pets +$50)",
          "40+ edited photos",
          "Online gallery with print release",
        ],
      },
    ],
    addOns: [
      { name: "Additional pet", price: "$50" },
      { name: "Extra 30 minutes", price: "$100" },
      { name: "Memorial session (older pet, gentle pacing)", price: "Included, just ask" },
      { name: "Print package (5 × 8×10)", price: "$100" },
      { name: "Custom framed canvas (16×20)", price: "$150" },
    ],
    pricingNote:
      "Memorial sessions for senior pets are handled with extra care. Reach out and we'll find a pace that works.",
    faqs: [
      {
        question:
          "How much does pet photography cost in the DC area?",
        answer:
          "Pet sessions start at $300 for a 45-minute in-home session and go up to $550 for a 75-minute Pet + Family session that includes portraits of the humans too. Additional pets are just $50 each.",
      },
      {
        question:
          "Do you offer memorial sessions for senior or aging pets?",
        answer:
          "Yes, at no extra charge. Memorial sessions are the same rate as any other pet session. I'll work at a gentle pace with extra patience and breaks so your pet stays comfortable the whole time.",
      },
      {
        question:
          "Can you photograph my cat or is this only for dogs?",
        answer:
          "I'm game for cats, dogs, rabbits and horses. In-home sessions work especially well for cats and shy pets since they're already in their comfort zone. I bring plenty of patience.",
      },
      {
        question:
          "What if my dog won't sit still for photos?",
        answer:
          "That's normal, and honestly it makes for the best photos. I work at the animal's pace, with plenty of breaks. High-energy dogs do great with the Outdoor Adventure session where they can just be themselves.",
      },
    ],
  },

  // ==========================================================================
  // 3. PERSONAL & PRO PORTRAITS
  // ==========================================================================
  {
    slug: "portraiture",
    noun: SERVICE_NOUNS.portraiture,
    umbrella: "portraits-pro",
    title: "Portraiture",
    tagline: "Portraits that actually look like you.",
    description:
      "Individual sessions for creatives, professionals, and personal branding.",
    intro: [
      "A good portrait isn't about a perfect pose. It's about looking like yourself on a really good day. I lean on guided direction and natural conversation to make the session feel like hanging out, not a performance.",
      "Sessions work for personal branding, creative portfolios, anniversary gifts, artist headshots, dating-app refreshes, or just because you deserve a set of photos you actually love. Outdoors, indoors, or in a rented studio, I'll help you plan the location and the pacing before we shoot.",
      "Pick the package below that gives you the time you want. Every package includes a full print release.",
    ],
    packages: [
      {
        name: "Premium",
        tagline: "A full creative session for brand, editorial, or portfolio work",
        price: "$700",
        duration: "90 minutes",
        inclusions: [
          "Unlimited outfit changes",
          "Multiple locations",
          "75+ edited photos",
          "Prints included",
          "Planning call",
          "Online gallery with print release",
        ],
      },
      {
        name: "Signature",
        tagline: "The standard portrait experience with room to explore",
        price: "$450",
        duration: "60 minutes",
        featured: true,
        inclusions: [
          "2 outfits",
          "1–2 locations",
          "50+ edited photos",
          "72-hour sneak peek",
          "Online gallery with print release",
        ],
      },
      {
        name: "Essentials",
        tagline: "A clean, efficient session for one look and one location",
        price: "$300",
        duration: "30 minutes",
        inclusions: [
          "1 outfit",
          "1 location",
          "25+ edited photos",
          "Online gallery with print release",
        ],
      },
    ],
    addOns: [
      { name: "Extra 30 minutes of coverage", price: "$100" },
      { name: "Additional outfit", price: "$50" },
      { name: "Additional location (within 5 mi)", price: "$50" },
      { name: "Rush gallery delivery (48 hours)", price: "$100" },
      { name: "Print package (5 × 8×10)", price: "$100" },
      { name: "Studio rental (sessions up to 1 hour)", price: "$250", description: STUDIO_RENTAL },
      { name: "Studio rental (sessions up to 2 hours)", price: "$350", description: STUDIO_RENTAL },
    ],
    faqs: [
      {
        question:
          "How much does a portrait session cost in Northern Virginia?",
        answer:
          "Portrait sessions start at $300 for a 30-minute Essentials session and go up to $700 for the 90-minute Premium, which includes unlimited outfit changes and multiple locations. Every package includes a full print release.",
      },
      {
        question:
          "What kinds of portraits do you shoot?",
        answer:
          "Personal branding, creative portfolios, artist headshots, dating app refreshes, anniversary gifts, or just a set of photos you actually love. I'll help plan the location before the session, and I can rent a studio as an add-on.",
      },
      {
        question:
          "What should I wear for a portrait session?",
        answer: outfitAnswer("portraiture"),
      },
      {
        question:
          "I'm not photogenic. Will I feel awkward?",
        answer:
          "Most people say that, and most people are wrong. I use gentle posing direction and natural conversation to keep things relaxed. It should feel like hanging out, not performing. You'll look like yourself on a really good day.",
      },
      {
        question:
          "Can I use the portraits for my business or personal brand?",
        answer:
          "Yes. Every portrait package includes a full print release, so you can use the images on your website, LinkedIn, social media, or anywhere else you need them.",
      },
    ],
  },
  {
    slug: "graduation",
    noun: SERVICE_NOUNS.graduation,
    umbrella: "portraits-pro",
    title: "Graduation",
    tagline: "Caps off to everything you earned.",
    description:
      "Solo, group, and family grad sessions across the DMV, with permits handled when you need one.",
    intro: [
      "Graduation is a big milestone: the cap, the gown, and the people who helped you get here.",
      "I handle the planning and the posing, and I can take care of a permit when your location needs one.",
      "Pick a solo, group or family session below. Permit handling for the National Mall and monuments is available whenever you need it.",
    ],
    packages: [
      {
        name: "Signature Graduate",
        group: "Solo",
        tagline:
          "A full-featured session that lets us capture both the classic cap-and-gown shots and your individual style",
        price: "$350",
        duration: "60 minutes",
        featured: true,
        inclusions: [
          "1–2 locations",
          "50+ edited photos",
          "2 outfits",
          "Permit assistance",
          "Online gallery with download + print rights",
          "72-hour sneak peek",
          "2-week turnaround",
        ],
      },
      {
        name: "Mini Cap & Gown",
        group: "Solo",
        tagline: "Quick cap & gown portraits for grads on a budget",
        price: "$250",
        duration: "30 minutes",
        inclusions: [
          "1 location",
          "25+ edited photos",
          "1 outfit",
          "Online gallery with download + print rights",
          "1-week turnaround",
        ],
      },
      {
        name: "Study Group Session",
        group: "Group",
        tagline:
          "Document the squad that survived your late-night study sessions (or karaoke nights)",
        price: "$350",
        priceNote: "Base (2 graduates) · +$50 per additional graduate",
        duration: "90 minutes",
        inclusions: [
          "1–2 nearby locations",
          "75+ edited photos",
          "5+ portraits per graduate",
          "Group shots",
          "Shared gallery with download + print rights",
          "72-hour sneak peek",
        ],
      },
      {
        name: "Family Graduation Session",
        group: "Group",
        tagline:
          "Celebrate together with portraits that blend cap-and-gown pride and candid family joy",
        price: "$400",
        priceNote: "Base (4 people) · +$25 per additional family member",
        duration: "60 minutes",
        inclusions: [
          "1 location",
          "50+ edited photos",
          "Solo and family combinations",
          "Posed and candid moments",
        ],
      },
    ],
    addOns: [
      {
        name: "National Mall / Monument permit handling",
        price: "$150",
      },
      { name: "Rush gallery delivery (48 hours)", price: "$100" },
      { name: "Additional location (within 5 mi)", price: "$50" },
      { name: "Extra 30 minutes of coverage", price: "$100" },
    ],
    pricingNote:
      "Have a question or an idea for the shoot? Use the inquiry form or email me directly and we'll start planning.",
    faqs: [
      {
        question:
          "How much do graduation photos cost in the DC area?",
        answer:
          "Solo grad sessions start at $250 for a 30-minute Mini Cap & Gown and go up to $350 for the 60-minute Signature Graduate with two outfits and multiple locations. Group sessions start at $350 for two graduates.",
      },
      {
        question:
          "Can you take graduation photos at the National Mall or monuments?",
        answer:
          "Yes. The National Mall, Lincoln Memorial, and other monuments are popular spots for DC-area graduation sessions. I handle the permit process for you as a $150 add-on so you don't have to worry about the paperwork.",
      },
      {
        question:
          "Do you offer group graduation sessions for friends?",
        answer:
          "Yes. The Study Group Session starts at $350 for two graduates and adds $50 per additional grad. Each person gets at least 5 individual portraits plus group shots, and you split the cost.",
      },
      {
        question:
          "Can my family be in the graduation photos too?",
        answer:
          "Yes. The Family Graduation Session ($400 for 60 minutes) mixes solo cap-and-gown portraits with family shots. Extra family members are just $25 each beyond the base group of four.",
      },
    ],
  },
  {
    slug: "corporate-headshots",
    noun: SERVICE_NOUNS["corporate-headshots"],
    umbrella: "portraits-pro",
    title: "Corporate Headshots",
    tagline: "Headshots that look professional and still look like you.",
    description:
      "Headshots at your office or another location, for teams and individuals across the DMV.",
    intro: [
      "Corporate headshots don't have to look corporate. I light every subject carefully, coach posture and expression in real time, and deliver images that are LinkedIn-ready without looking like a template.",
      "For teams, I match lighting, framing, and background across every person so your About page looks consistent, instead of mismatched crops from five different photographers over the years.",
      "One person or a full office, there's a package below for it, from quick solo sessions to on-site half-days.",
    ],
    packages: [
      {
        name: "On-site Half-Day",
        group: "Team",
        tagline: "I set up at your office",
        price: "$2,000",
        duration: "4 hours",
        inclusions: [
          "Up to 20 headshots",
          "Full mobile lighting kit + backdrop",
          "2 retouched images per person",
          "Consistent style across the team",
        ],
      },
      {
        name: "Team Bundle",
        group: "Team",
        tagline: "Matching headshots for teams of 5 or more",
        price: "$150",
        priceNote: "Per person · minimum 5 people",
        duration: "15 min per person",
        inclusions: [
          "Consistent framing + lighting across the team",
          "1 retouched image per person",
          "At your office or another location",
          "Single shared gallery for HR",
        ],
      },
      {
        name: "Professional",
        group: "Individual",
        tagline: "Multiple looks for serious personal branding",
        price: "$400",
        duration: "45 minutes",
        featured: true,
        inclusions: [
          "2 backgrounds",
          "5 final retouched images",
          "Multiple poses and expressions",
          "48-hour turnaround",
        ],
      },
      {
        name: "Individual",
        group: "Individual",
        tagline: "Quick turnaround for one person, one look",
        price: "$250",
        duration: "20 minutes",
        inclusions: [
          "1 background",
          "3 final retouched images",
          "Coaching on posture + expression",
          "48-hour turnaround",
        ],
      },
    ],
    addOns: [
      { name: "Additional retouched image", price: "$50 each" },
      { name: "Additional background", price: "$50" },
      { name: "Rush delivery (24 hours)", price: "$100" },
      { name: "Extra person (Team Bundle expansion)", price: "$150" },
      { name: "Studio rental (sessions up to 1 hour)", price: "$250", description: STUDIO_RENTAL },
      { name: "Studio rental (sessions up to 2 hours)", price: "$350", description: STUDIO_RENTAL },
    ],
    faqs: [
      {
        question:
          "How much do corporate headshots cost in Northern Virginia?",
        answer:
          "Individual headshots start at $250 for a quick 20-minute session with 3 retouched images. For a more in-depth personal branding session, the Professional package is $400 for 45 minutes with 5 retouched images. Team sessions start at $150 per person (minimum 5).",
      },
      {
        question:
          "Can you come to our office for team headshots?",
        answer:
          "Yes. The On-site Half-Day package ($2,000) covers up to 20 headshots at your office. I bring a full mobile lighting kit and backdrop so we can set up in a conference room or lobby and keep everyone's day moving.",
      },
      {
        question:
          "How fast can we get our headshots back?",
        answer:
          "Standard turnaround is 48 hours for individual sessions. For rush jobs, I offer 24-hour delivery for $100. Team galleries are delivered within a week with consistent editing across every person.",
      },
      {
        question:
          "Will our team headshots look consistent and match?",
        answer:
          "Yes. I match lighting, framing, background, and editing across every team member, so your About page finally looks consistent instead of a patchwork of different photographers over the years.",
      },
    ],
  },

  // ==========================================================================
  // 4. BRAND & EVENTS
  // ==========================================================================
  {
    slug: "corporate-community-events",
    noun: SERVICE_NOUNS["corporate-community-events"],
    umbrella: "brand-events",
    title: "Corporate & Community Events",
    tagline: "Coverage for conferences, galas and receptions.",
    description:
      "Conferences, galas, receptions, and community events across the DMV.",
    intro: [
      "I shoot corporate and community events the same way I shoot weddings. I cover the keynote and the grip-and-grins, but I also look for the unscripted moments: the sidebar conversations, the laugh during the Q&A, the engineer frantically fixing the demo backstage, residents catching up over a beer at the apartment happy hour.",
      "This page covers multi-day conferences, speaker panels, nonprofit galas, balls, corporate receptions, social-club anniversary dinners, Hill receptions, apartment-community happy hours, holiday parties, and pop-up markets. If it's a live event with people in a room, it belongs here. Same-day social-media selects are available on request so your marketing team can post while the event is winding down, and the full gallery arrives within a week.",
      "Pick the length of coverage below that fits your program, from a half-day to a multi-day conference.",
    ],
    packages: [
      {
        name: "Multi-Day Conference",
        tagline: "Ongoing coverage across a multi-day program",
        price: "Custom quote",
        inclusions: [
          "Dedicated photographer across the full program",
          "Daily social selects delivered overnight",
          "Second shooter available",
          "Dedicated editing turnaround schedule",
        ],
      },
      {
        name: "Full Day",
        tagline: "End-to-end coverage for single-day events",
        price: "$2,200",
        duration: "8 hours",
        featured: true,
        inclusions: [
          "Full event documentation",
          "300+ edited photos",
          "Same-day social selects (up to 20)",
          "1-week full gallery delivery",
        ],
      },
      {
        name: "Half-Day",
        tagline: "A focused half-day of coverage",
        price: "$1,200",
        duration: "4 hours",
        inclusions: [
          "Full event documentation",
          "150+ edited photos",
          "Same-day social selects (up to 10)",
          "1-week full gallery delivery",
        ],
      },
      {
        name: "Community Event",
        tagline: "Apartment happy hours, holiday parties, and resident events",
        price: "$800",
        duration: "3 hours",
        inclusions: [
          "Full event documentation",
          "Resident candids + atmosphere shots",
          "Vendor and decor coverage",
          "100+ edited photos",
          "Same-day social selects (up to 10)",
          "Commercial usage rights",
        ],
      },
    ],
    addOns: [
      { name: "Second shooter", price: "$500" },
      { name: "Extra hour of coverage", price: "$250" },
      { name: "Rush gallery delivery (24 hours)", price: "$250" },
      { name: "Same-day edited social selects", price: "$150" },
      { name: "Branded photo-booth corner (logo backdrop)", price: "$400" },
    ],
    guides: [
      {
        question: "Booking a live music show, a band's set or a stage performance?",
        line: "That has its own coverage and prices.",
        service: "concerts-performances",
      },
    ],
    pricingNote:
      "Recurring schedules, like monthly community events or quarterly conferences, get a discounted rate. Need video alongside stills? I've started taking on select video projects, so ask about combined coverage.",
    faqs: [
      {
        question:
          "How much does event photography cost in the DC area?",
        answer:
          "Event coverage starts at $800 for 3 hours (community events) and goes up to $2,200 for a full 8-hour day. Multi-day conferences are custom quoted. Same-day social selects are available so your team can post while the event is still happening.",
      },
      {
        question:
          "Do you photograph corporate conferences and galas in DC?",
        answer:
          "Yes. I cover conferences, galas, receptions, nonprofit events, and Hill receptions. I cover keynotes, panels, candid networking moments, and formal posed shots with the same documentary approach.",
      },
      {
        question:
          "Can we get same-day photos for social media during the event?",
        answer:
          "Yes. Same-day social selects are included with most packages, up to 20 edited images for full-day coverage. Your marketing team can start posting while the event is still winding down.",
      },
      {
        question:
          "Do you offer discounts for recurring events?",
        answer:
          "Yes. Recurring schedules like monthly community events, quarterly conferences, or regular apartment happy hours get a discounted rate. Reach out and I'll put together a retainer that makes sense for your calendar.",
      },
    ],
  },
  {
    slug: "concerts-performances",
    noun: SERVICE_NOUNS["concerts-performances"],
    umbrella: "brand-events",
    title: "Concerts & Performances",
    tagline: "Live shows, from the openers to the last song.",
    description:
      "Live concerts, band sets, recitals, and stage performances across the DMV.",
    intro: [
      "Concert and performance photography is its own discipline. The light changes fast, people move unpredictably, and you get one chance at the moment the crowd loses it. I shoot the headliner and the openers, the soundcheck and the load-out, the front-row faces and the bassist's grin three songs in.",
      "You might be a touring artist passing through DC, a local band playing your album release, a venue building a year-end recap, or an organizer documenting a recital, showcase, or stage performance. Whichever it is, I'll work with your stage manager and lighting crew so I'm never in the way of the show. Same-day social selects are available so your team can post while people are still talking about the set.",
      "Pick the package below that fits the run of the show: a single set, a full bill, or a multi-night residency.",
    ],
    guides: [
      {
        question: "Need the brand or venue side of the night?",
        line: "Sponsor activations, the lobby photo wall and posed VIP meet-and-greet shots have their own page.",
        service: "brand-commercial",
      },
      {
        question: "More reception or gala than concert?",
        line: "Receptions and galas have their own coverage and prices.",
        service: "corporate-community-events",
      },
    ],
    packages: [
      {
        name: "Multi-Night Residency",
        tagline: "Multi-night runs, festivals, and full tour stops",
        price: "Custom quote",
        inclusions: [
          "Dedicated photographer across the run",
          "Daily social selects delivered overnight",
          "Crowd, stage, and backstage coverage",
          "Full gallery + tour-ready exports",
        ],
      },
      {
        name: "Full Bill",
        tagline: "All openers + headliner, doors to load-out",
        price: "$1,100",
        duration: "Up to 6 hours",
        featured: true,
        inclusions: [
          "Full event documentation",
          "All performing acts covered",
          "Crowd + atmosphere shots",
          "200+ edited photos",
          "Same-day social selects (up to 15)",
          "1-week full gallery delivery",
        ],
      },
      {
        name: "Headliner Set",
        tagline: "A focused set on the main performance",
        price: "$550",
        duration: "Up to 3 hours (3-song rule respected)",
        inclusions: [
          "Headliner set coverage",
          "Crowd + lighting frames",
          "100+ edited photos",
          "Same-day social selects (up to 10)",
          "1-week full gallery delivery",
        ],
      },
      {
        name: "Recital / Showcase",
        tagline: "School recitals, dance showcases, and stage performances",
        price: "$450",
        duration: "Up to 2 hours",
        inclusions: [
          "Full performance coverage",
          "Posed group + cast shots",
          "60+ edited photos",
          "Online gallery with print release",
        ],
      },
    ],
    addOns: [
      { name: "Backstage / green-room coverage", price: "$200" },
      { name: "Soundcheck coverage", price: "$150" },
      { name: "Extra hour of coverage", price: "$250" },
      { name: "Rush gallery delivery (24 hours)", price: "$250" },
      { name: "Vertical reels / BTS clips", price: "$200" },
    ],
    pricingNote:
      "Press credentials and venue clearance are the artist's or venue's responsibility. I'm happy to coordinate directly with your tour manager or venue contact ahead of the show.",
    faqs: [
      {
        question:
          "How much does concert photography cost in the DC area?",
        answer:
          "Concert coverage starts at $450 for a 2-hour recital or showcase and goes up to $1,100 for a full-bill show covering all acts over 6 hours. Multi-night residencies and festival runs are custom quoted.",
      },
      {
        question:
          "Do you respect the 3-song rule at concerts?",
        answer:
          "Yes, always. I work within whatever access the venue or artist grants, whether that's the standard 3-song rule from the pit or full-set access. I'll coordinate with your tour manager or venue contact ahead of time.",
      },
      {
        question:
          "Can you deliver photos the same night for social media?",
        answer:
          "Yes. Same-day social selects are available with most packages, so your team can post while people are still talking about the show. Full galleries are delivered within a week.",
      },
      {
        question:
          "Do you photograph school recitals and dance showcases too?",
        answer:
          "Yes. The Recital / Showcase package ($450 for 2 hours) covers the full performance plus posed group and cast shots afterward. It works well for dance recitals, school concerts, and theater showcases.",
      },
    ],
  },
  {
    slug: "brand-commercial",
    noun: SERVICE_NOUNS["brand-commercial"],
    umbrella: "brand-events",
    title: "Brand & Commercial Content",
    tagline: "Photography for studios, small businesses, and brand campaigns.",
    description:
      "Class shoots, instructor portraits, product, and lifestyle marketing content across the DMV.",
    intro: [
      "This is for businesses that need a steady supply of photos of their own space and their own people. I've shot fitness and yoga classes for promo, instructor portraits, product flatlays, and lifestyle marketing content for small DMV brands.",
      "Every shoot is built around how you'll actually use the photos: social posts, web hero images, flyers, leasing decks, instructor headshots, recap reels, or product listings. I'll plan a shot list with you ahead of time so we get the social-ready selects fast and the full gallery shortly after.",
      "Pick the package below that fits the scope of your campaign. If you're running an ongoing series, reach out: recurring schedules get a discounted rate.",
    ],
    guides: [
      {
        question: "Hosting a live event for the brand?",
        line: "Class showcases, launch parties and resident happy hours have their own coverage and prices.",
        service: "corporate-community-events",
      },
    ],
    packages: [
      {
        name: "Brand Half-Day",
        tagline: "Multi-class days, full studio shoots, or full product catalogs",
        price: "$1,600",
        duration: "4 hours",
        inclusions: [
          "Full studio or location coverage",
          "150+ edited photos",
          "Same-day social selects (up to 15)",
          "1-week full gallery delivery",
          "Commercial usage rights",
        ],
      },
      {
        name: "Class / Workshop Shoot",
        tagline: "Single fitness or yoga class with action + instructor portraits",
        price: "$500",
        duration: "90 minutes",
        featured: true,
        inclusions: [
          "In-class action coverage",
          "Instructor portraits",
          "Studio interior + branded detail shots",
          "40+ edited photos",
          "Commercial usage rights",
        ],
      },
      {
        name: "Product / Lifestyle",
        tagline: "Flatlay or in-context product photography for small brands",
        price: "$550",
        duration: "2 hours",
        inclusions: [
          "Up to 15 product SKUs",
          "Mix of flatlay + lifestyle frames",
          "30+ edited photos",
          "Web-ready exports",
          "Commercial usage rights",
        ],
      },
      {
        name: "Brand Mini",
        tagline: "Quick instructor or storefront promo session",
        price: "$400",
        duration: "45 minutes",
        inclusions: [
          "1 location",
          "20+ edited photos",
          "Headshot + lifestyle frames",
          "48-hour turnaround",
          "Commercial usage rights",
        ],
      },
    ],
    addOns: [
      { name: "Same-day edited social selects", price: "$150" },
      { name: "Vertical reels / BTS clips", price: "$200" },
      { name: "Extra hour of coverage", price: "$250" },
      { name: "Rush gallery delivery (24 hours)", price: "$150" },
      { name: "Additional product SKUs (per 5)", price: "$100" },
    ],
    pricingNote:
      "Recurring schedules, like monthly classes or quarterly product drops, get a discounted rate. Ask about a retainer.",
    faqs: [
      {
        question:
          "How much does brand photography cost in Northern Virginia?",
        answer:
          "Brand content starts at $400 for a 45-minute Brand Mini session and goes up to $1,600 for a half-day shoot covering multiple classes, full studio shoots, or product catalogs. Commercial usage rights are included with every package.",
      },
      {
        question:
          "Do you photograph fitness classes and yoga studios?",
        answer:
          "Yes. Class and workshop shoots are some of my favorite brand sessions. The Class/Workshop package ($500 for 90 minutes) covers in-class action, instructor portraits, and studio interior shots, all with commercial usage rights included.",
      },
      {
        question:
          "Are commercial usage rights included in the price?",
        answer:
          "Yes. Commercial usage rights are included with every brand and commercial package. You can use the images on your website, social media, ads, flyers, and any other marketing materials without additional licensing fees.",
      },
      {
        question:
          "Do you offer discounted rates for recurring brand content?",
        answer:
          "Yes. If you're running a regular schedule, like monthly class shoots, quarterly product drops, or seasonal campaigns, I'll set up a retainer at a discounted per-session rate. Reach out and we'll find a rhythm that works.",
      },
    ],
  },
  {
    slug: "real-estate",
    noun: SERVICE_NOUNS["real-estate"],
    umbrella: "brand-events",
    title: "Real Estate & Airbnb",
    tagline: "Listing photos that actually move properties.",
    description:
      "Listing photography for agents, property managers, and short-term rental hosts across the DMV.",
    intro: [
      "Listing photos sell the property before anyone walks through the door. I shoot wide, level, and bright, with clean verticals, careful exposure blending, and natural light, so every room looks like a place buyers and renters can picture themselves in.",
      "I work with realtors on single listings and bulk turnarounds, and with Airbnb / short-term-rental hosts who need a refresh every season or after a renovation. Twilight exterior shots are available as an add-on for the listings that need a marquee hero image.",
      "Pick the package below that fits the property. Agents who need a steady weekly schedule can ask about discounted rates.",
    ],
    packages: [
      {
        name: "Listing + Twilight",
        tagline: "Full daytime interior + exterior, plus a twilight exterior set",
        price: "$500",
        duration: "Up to 3,500 sq ft",
        featured: true,
        inclusions: [
          "Full interior coverage",
          "Daytime exterior (front + back)",
          "Twilight exterior hero shots",
          "30+ edited photos",
          "MLS-ready exports + web-optimized set",
          "24-hour turnaround",
        ],
      },
      {
        name: "Single Listing",
        tagline: "Standard listing photography for a single property",
        price: "$250",
        duration: "Up to 3,500 sq ft",
        inclusions: [
          "Full interior coverage",
          "Daytime exterior (front + back)",
          "25+ edited photos",
          "MLS-ready exports + web-optimized set",
          "24-hour turnaround",
        ],
      },
      {
        name: "Airbnb Refresh",
        tagline: "Seasonal or post-renovation refresh for short-term rentals",
        price: "$300",
        duration: "Up to 2,500 sq ft",
        inclusions: [
          "Full interior coverage",
          "Lifestyle vignettes (coffee, towels, table settings)",
          "20+ edited photos",
          "Optimized for Airbnb / VRBO listings",
          "48-hour turnaround",
        ],
      },
      {
        name: "Bulk Listing Bundle",
        tagline: "For agents and PMs who need consistent turnaround",
        price: "$200",
        priceNote: "Per listing · minimum 4 listings/month",
        duration: "Up to 3,500 sq ft each",
        inclusions: [
          "Same-style editing across all listings",
          "Priority scheduling",
          "24-hour turnaround",
          "Single invoice + monthly billing",
        ],
      },
    ],
    addOns: [
      { name: "Twilight exterior add-on (single listing)", price: "$250" },
      { name: "Drone aerial shots", price: "$200" },
      { name: "Floor plan (2D)", price: "$100" },
      { name: "Property over 3,500 sq ft", price: "$100 per 1,000 sq ft" },
      { name: "Same-day rush turnaround", price: "$100" },
      { name: "Virtual staging (per room)", price: "$40" },
    ],
    pricingNote:
      "Agents shooting 4+ listings a month qualify for the Bulk Listing Bundle rate. Drone aerials are weather- and FAA-permitting.",
    faqs: [
      {
        question:
          "How much does real estate photography cost in Northern Virginia?",
        answer:
          "A standard single listing is $250 with 24-hour turnaround. The Listing + Twilight package is $500 and adds twilight exterior shots. For agents shooting 4+ listings a month, the Bulk Bundle drops the price to $200 per listing.",
      },
      {
        question:
          "How fast do you deliver listing photos?",
        answer:
          "Standard turnaround is 24 hours for all listing packages. If you need them faster, same-day rush delivery is available for $100. Airbnb Refresh photos are delivered within 48 hours.",
      },
      {
        question:
          "Do you offer drone photography for listings?",
        answer:
          "Yes. Drone aerial shots are available as a $200 add-on for any listing package. Drone flights are weather- and FAA-permitting, but I'll work with your schedule to get them done as close to the interior shoot as possible.",
      },
      {
        question:
          "Do you photograph Airbnb and short-term rental properties?",
        answer:
          "I do. The Airbnb Refresh package ($300) is built for short-term rental hosts who need seasonal or post-renovation updates. It includes lifestyle vignettes (coffee setups, towel arrangements, table settings) optimized for Airbnb and VRBO listings.",
      },
    ],
  },

  // ==========================================================================
  // HIDDEN — preserved for future
  // ==========================================================================
  {
    slug: "modeling",
    noun: SERVICE_NOUNS.modeling,
    umbrella: "portraits-pro",
    title: "Modeling",
    hidden: true,
    tagline: "Test shoots, digitals, and portfolio-builders.",
    description:
      "Digitals, test shoots, and editorial work for working and aspiring models.",
    intro: [
      "Whether you're building your first book, updating digitals for your agency, or developing a creative concept for tear sheets, I love collaborating with models and creative teams to make something that actually stands out.",
      "I'm happy to help coordinate hair and makeup referrals in the DMV, or work with your existing team. Every session starts with a quick concept call so we show up on the same page.",
      "The packages below run from fast-turnaround digitals to full editorial stories. Pick the one that fits where your book is headed.",
    ],
    packages: [
      {
        name: "Editorial",
        tagline: "Build a concept-driven story from scratch",
        price: "$850",
        duration: "3–4 hours",
        inclusions: [
          "4+ looks across multiple locations",
          "Concept + mood-board development",
          "50+ edited images",
          "Tear-sheet quality retouching on selects",
          "HMUA referrals available",
        ],
      },
      {
        name: "Test Shoot",
        tagline: "A focused session to add polished work to your book",
        price: "$500",
        duration: "2 hours",
        featured: true,
        inclusions: [
          "2–3 looks",
          "Concept consult beforehand",
          "30+ edited portfolio images",
          "Print + web-ready exports",
          "Online gallery with usage rights",
        ],
      },
      {
        name: "Digitals",
        tagline: "Clean, unretouched polaroids for agency submissions",
        price: "$250",
        duration: "45 minutes",
        inclusions: [
          "Simple, neutral backgrounds",
          "Full-length, 3/4, and headshot frames",
          "15+ unretouched digitals",
          "24-hour turnaround",
        ],
      },
    ],
    addOns: [
      { name: "Rush digital delivery (4 hours)", price: "$75" },
      { name: "Additional look", price: "$150" },
      { name: "Advanced retouching (per image)", price: "$35" },
      { name: "HMUA coordination fee", price: "$100" },
      { name: "Studio rental (sessions up to 1 hour)", price: "$250", description: STUDIO_RENTAL },
      { name: "Studio rental (sessions up to 2 hours)", price: "$350", description: STUDIO_RENTAL },
      { name: "Studio rental (Editorial)", price: "$600", description: STUDIO_RENTAL },
    ],
    pricingNote:
      "Agencies and creative teams: reach out for multi-model day rates and recurring test-shoot programs.",
    faqs: [
      {
        question:
          "How much does a model test shoot cost in the DC area?",
        answer:
          "Test shoots start at $500 for a 2-hour session with 2-3 looks and 30+ edited portfolio images. For a full editorial story with concept development, the Editorial package is $850 for a half-day shoot.",
      },
      {
        question:
          "Do you shoot agency digitals for model submissions?",
        answer:
          "I do. The Digitals package ($250 for 45 minutes) delivers clean, unretouched frames (full-length, 3/4, and headshot) on a neutral background with 24-hour turnaround. Agency-ready formats included.",
      },
      {
        question:
          "Can you help coordinate hair and makeup for a shoot?",
        answer:
          "Yes. I have HMUA referrals in the DMV area and I'm happy to coordinate with your existing team. Every session starts with a concept call so we're on the same page before anyone shows up on set.",
      },
    ],
  },
  // ==========================================================================
  // WEDDING FILMS (sibling to Weddings under the Weddings & Couples umbrella)
  // ==========================================================================
  {
    slug: "wedding-films",
    noun: SERVICE_NOUNS["wedding-films"],
    umbrella: "weddings-couples",
    title: "Wedding Films",
    tagline: "Wedding films, told the way you'd tell the story yourself.",
    description:
      "Wedding film coverage across the DMV, either alongside photo or as a standalone production. Each booking is set up around your priorities: photo-led with a partner videographer, video-led with a partner photographer, or solo coverage at lighter scopes.",
    intro: [
      "A photo album captures the day. A wedding film captures how it felt. Photo is what I shoot most weekends, and I also make films for couples who want both or want video to be the centerpiece. Smaller films are just me. When the day is bigger, or you want photo and video covered at the same time, I bring a partner.",
      "I plan each booking around your priorities. If photo is the centerpiece of your day, I lead the photo side and bring a partner videographer to cover the film work. If video matters more (say, for a culturally significant ceremony, an out-of-town family member who can't attend, or a couple who values motion over stills), I film and bring a partner photographer. Either way, you have one point of contact for both.",
      "Solo tiers are detailed first for couples who want only video coverage from me, or who want a single shooter who can switch into photography after the ceremony to keep the day-of cost down. Hybrid tiers are detailed below that.",
    ],
    guides: [
      {
        question: "Already have a photo package booked?",
        line: "Reach out and we'll talk through which video tier fits. Photo and film together get one contract and one point of contact. The Weddings page says what each photo package includes.",
        service: "weddings",
      },
    ],
    packages: [
      // Solo tiers, first as the intro says: Julian alone, or with one partner
      // for the full day. For couples who want no photo coverage, or a tighter
      // budget.
      {
        name: "Solo Ceremony Film",
        tagline: "Just the ceremony and a few key reception moments",
        price: "Starting at $2,500",
        duration: "Up to 4 hr",
        group: "Solo",
        crewSize: "Solo",
        inclusions: [
          "3–5 minute ceremony highlight",
          "Multi-cam ceremony cut (2 cameras)",
          "2 rounds of revisions",
        ],
      },
      {
        name: "Solo Hybrid",
        tagline: "Ceremony video + rest-of-day photo, single shooter",
        price: "Starting at $4,000",
        duration: "Up to 4 hr video + up to 6 hr photo",
        group: "Solo",
        featured: true,
        crewSize: "Solo",
        honestyNote:
          "The first 10–15 minutes after the recessional are gear-switch time. I break down audio recorders, lav mics, and camera tripods, then switch to photo bodies. Immediately-post-ceremony candids will be limited. From cocktail hour onward, full photo coverage. If you want zero coverage gap, the Documentary or Story Film hybrid tiers (with a partner videographer covering the transition) are the better fit.",
        inclusions: [
          "Photo gallery (matches Essentials photo package)",
          "3–5 minute ceremony highlight",
          "Multi-cam ceremony cut (2 cameras)",
          "2 rounds of revisions",
        ],
      },
      {
        name: "Solo Story Film",
        tagline: "Full-day video coverage with no photo from me",
        price: "Starting at $4,500",
        duration: "Full day",
        group: "Solo",
        crewSize: "Julian + 1 partner videographer",
        inclusions: [
          "6–9 minute highlight film",
          "Full multi-cam ceremony cut",
          "Key reception cuts (speeches + first dance)",
          "2 rounds of revisions",
        ],
      },
      // Hybrid tiers: Julian with partners. Who leads is decided on the consult
      // call, by which craft is more central to the day.
      {
        name: "Documentary",
        tagline: "Story-led record of the day, with a short highlight film for easy sharing",
        price: "+$2,400 added to your photo package",
        duration: "Up to 6 hr photo + up to 6 hr video",
        group: "Hybrid Photo + Video",
        crewSize: "Julian + 1 partner",
        inclusions: [
          "Photo gallery (per chosen photo tier)",
          "4–6 minute highlight film",
          "Multi-cam ceremony cut (30–60 min)",
          "2 rounds of revisions",
        ],
      },
      {
        name: "Story Film",
        tagline: "Full-day coverage with a deeper edit and pre-wedding interview",
        price: "+$3,500 added to your photo package",
        duration: "Full day photo + full day video",
        group: "Hybrid Photo + Video",
        crewSize: "Julian + 1 partner",
        inclusions: [
          "Photo gallery (per chosen photo tier)",
          "6–9 minute highlight film",
          "Multi-cam ceremony cut (30–60 min)",
          "Multi-cam speeches cut",
          "Multi-cam first dance cut",
          "Couple sit-down interview (audio + video, ~30–45 min) cut into highlight as voiceover",
          "2 rounds of revisions",
        ],
      },
      {
        name: "Cinematic",
        tagline: "The full feature: two videographers and multi-cam coverage of every key moment",
        price: "+$6,000 added to your photo package",
        duration: "Full day + extended pre-event",
        group: "Hybrid Photo + Video",
        crewSize: "Julian + 2 partners",
        inclusions: [
          "Photo gallery (per chosen photo tier)",
          "30–60 second social media teaser",
          "9–13 minute highlight film",
          "Multi-cam ceremony cut (30–60 min)",
          "Multi-cam speeches cut",
          "Multi-cam first dance cut",
          "Multi-cam parent dances cut",
          "Couple sit-down interview",
          "Bridal party sit-down interview",
          "Day-of run-and-gun guest interviews",
          "Standalone 2–3 minute interview cut",
          "Drone establishing shots (when conditions allow)",
          "Engagement session b-roll capture",
          "2 rounds of revisions",
        ],
      },
      {
        name: "Signature Film",
        tagline: "Bespoke production for couples who want something specific",
        price: "By Inquiry",
        duration: "Custom",
        group: "Hybrid Photo + Video",
        inclusions: [
          "Custom production scoped to your day",
          "Extended interview work available",
          "Multi-event coverage (rehearsal dinner, day-after brunch) available",
          "Travel-heavy weddings, domestic and international",
          "Reach out for a quote",
        ],
      },
    ],
    addOns: [
      {
        name: "Raw footage delivery",
        price: "+$500",
        description: "Full SD card download.",
      },
      {
        name: "Social media teaser",
        price: "+$400",
        description:
          "30–60 second teaser for sharing. Included at Cinematic.",
      },
      {
        name: "Live-stream ceremony",
        price: "+$1,200",
        description: "Single-camera with audio. Requires venue Wi-Fi.",
      },
      {
        name: "Additional hour of coverage",
        price: "+$400/hr",
        description: "Per shooter.",
      },
      {
        name: "Additional videographer for the day",
        price: "+$900/day",
      },
      {
        name: "Engagement session b-roll capture",
        price: "+$300",
        description:
          "Cutaway b-roll captured during the engagement session, used under interview voiceover in the highlight. Included at Cinematic.",
      },
      {
        name: "Additional revision round",
        price: "+$250/round",
        description: "Beyond the 2 rounds included.",
      },
    ],
    pricingNote:
      "Travel mirrors photography travel fees. Paid in full at contract signing: free raw footage delivery + 10% off total package.",
    faqs: [
      {
        question: "Why do you offer this if you're primarily a photographer?",
        answer:
          "Couples regularly ask for both. The alternative is two separate vendors, which adds coordination work to a planning process that's already heavy. Hybrid coverage with a single point of contact is simpler.",
      },
      {
        question: "How do you decide who leads photo vs. video?",
        answer:
          "On the consult call. Whichever craft is more central to your day is what I lead, and I bring a vetted partner for the other side.",
      },
      {
        question: "Why is the multi-cam ceremony cut listed as 30–60 minutes?",
        answer:
          "Because ceremonies vary. A short courthouse-style ceremony might land closer to 30 minutes. A full Mass with Communion, multilingual readings, or extended cultural elements can run an hour or more. The cut covers what the ceremony actually was, start to finish, multi-cam.",
      },
      {
        question: "Why is there a coverage gap in the Solo Hybrid tier?",
        answer:
          "Because I'm switching gear bags between ceremony and reception. I break down audio recorders, lav mics, and camera tripods, then set up the photo bodies. It usually takes 10–15 minutes. If you want zero gap, the Documentary or Story Film hybrid tiers (with a partner videographer covering the transition) are the better fit.",
      },
      {
        question: "Can I add video to my existing photo booking?",
        answer:
          "Yes. Reach out and we'll talk through which video tier fits your existing package.",
      },
      {
        question: "Who edits my video?",
        answer:
          "I do, from the first cut through color, audio mix, and music sync. Two rounds of revisions are included, and additional rounds are $250 each.",
      },
      {
        question: "What's the turnaround on the final video?",
        answer:
          "Roughly 8–10 weeks for the highlight film and 10–12 weeks for the full multi-cam cuts. Specific dates land in the contract.",
      },
      {
        question: "Do you do destination weddings?",
        answer:
          "Yes. Travel fees mirror the photography travel structure already published on the Weddings page.",
      },
      {
        question: "What if I want a tier between Story Film and Cinematic?",
        answer:
          "I can put together a custom quote. Reach out and we'll talk through what would fit. Most often this means Story Film with one or two Cinematic-tier add-ons (drone, social teaser, bridal party interviews) layered on top.",
      },
    ],
  },
];

// The gallery a quote links: the service's sample gallery set in Studio,
// else the site's own portfolio page for the service, when that page shows
// photos or films (a page of placeholders would be worse than the prompt to
// fill one in). A hidden portfolio is never linked.
export function sampleGalleryFor(
  service: Pick<ServiceCategory, "slug" | "sampleGalleryUrl"> | undefined,
  portfolios: Pick<PortfolioCategory, "slug" | "serviceSlug" | "hidden" | "images" | "videos">[],
): string | undefined {
  const studio = service?.sampleGalleryUrl?.trim();
  if (studio) return studio;
  if (!service) return undefined;
  const page = portfolios.find((p) => showsWork(p) && (p.serviceSlug ?? p.slug) === service.slug);
  return page ? portfolioUrl(page.slug) : undefined;
}

// A portfolio page worth sending someone to: shown on the site, with photos on
// it, or films that show there.
export function showsWork(p: Pick<PortfolioCategory, "hidden" | "images" | "videos">): boolean {
  return !p.hidden && (p.images.length > 0 || shownFilms(p.videos).length > 0);
}

// The gallery to offer after this one: the next with work on it in the order
// the Portfolio page lists them, going round to the first after the last. A
// gallery with nothing on it starts from its own place too. Undefined when no
// other has any work.
export function nextGallery<Gallery extends Pick<PortfolioCategory, "slug" | "hidden" | "images" | "videos">>(
  inOrder: Gallery[],
  slug: string,
): Gallery | undefined {
  const after = inOrder.findIndex((p) => p.slug === slug) + 1;
  return [...inOrder.slice(after), ...inOrder.slice(0, after)].find((p) => p.slug !== slug && showsWork(p));
}

export const portfolioUrl = (slug: string) => `${SITE_URL}/portfolio/${slug}`;
export const serviceUrl = (slug: string) => `${SITE_URL}/services/${slug}`;

// The portfolio pages a draft may link for a client who asked to see work:
// the service's sample gallery first, then up to `more` other pages with work
// on them, as "Title: address" lines.
export function portfolioLines(
  portfolios: Pick<PortfolioCategory, "slug" | "title" | "hidden" | "images" | "videos">[],
  sampleGalleryUrl: string | undefined,
  more: number,
): string[] {
  const pages = portfolios
    .filter((p) => showsWork(p) && portfolioUrl(p.slug) !== sampleGalleryUrl)
    .slice(0, more)
    .map((p) => `${p.title}: ${portfolioUrl(p.slug)}`);
  return sampleGalleryUrl ? [`A sample gallery for this service: ${sampleGalleryUrl}`, ...pages] : pages;
}

// What a service's turnaround counts to: the film where the service hands one
// over (owes in src/lib/deliveries.ts), the gallery everywhere else.
const turnaroundLabel = (slug?: string) =>
  owes({ serviceType: slug }).includes("film") ? "Film turnaround" : "Gallery turnaround";

// The service's turnaround as a line for a prompt, when Studio sets one (0
// counts as none set, as everywhere it's read).
export function turnaroundLine(
  service: Partial<Pick<ServiceCategory, "slug" | "turnaroundDays">> | undefined,
): string | undefined {
  const days = service?.turnaroundDays;
  return days && days > 0 ? `${turnaroundLabel(service.slug)}: ${days} days after the shoot.` : undefined;
}

// A service's booking terms set in Studio, as rows: the retainer, the date
// hold and the turnaround. A hold or turnaround of 0 counts as none
// set, as everywhere they're read; a retainer of 0 is a real 0%.
const NOT_SET = "Not set in Studio";
export function bookingTerms(
  s: Partial<Pick<ServiceCategory, "slug" | "retainerPercent" | "holdDays" | "turnaroundDays">>,
): { label: string; value: string }[] {
  const days = (n?: number | null) => (n ? `${n} ${n === 1 ? "day" : "days"}` : NOT_SET);
  return [
    { label: "Retainer", value: s.retainerPercent != null ? `${s.retainerPercent}%` : NOT_SET },
    { label: "Date hold", value: days(s.holdDays) },
    { label: turnaroundLabel(s.slug), value: days(s.turnaroundDays) },
  ];
}

// Slug → catalog display title (e.g. "wedding-films" → "Wedding Films").
// Falls back to title-casing an unknown slug.
export function serviceTitle(slug?: string): string | undefined {
  if (!slug) return undefined;
  return services.find((s) => s.slug === slug)?.title || titleCaseSlug(slug);
}

// What search engines are told a service is called: its name on the site, with
// "Photography" after it, since "Weddings" alone doesn't say what is offered.
// A name that says so already stays as it is, and so does the films'.
export function searchedName({ slug, title }: { slug: string; title: string }): string {
  return slug === FILM_SERVICE || /photo|headshot/i.test(title) ? title : `${title} Photography`;
}

// What an open film's link to its service's packages says.
export const pricesWords = (slug: string): string =>
  slug === FILM_SERVICE ? "Film packages and pricing" : "Packages and pricing";

// What a link from a service to its gallery says.
export const galleryWords = (slug: string): string => (slug === FILM_SERVICE ? "See the films" : "See the gallery");
