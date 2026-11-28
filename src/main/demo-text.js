'use strict';

// The words of the demo account's sample mail, in each language Rukoo has: the names of the two folders the seed
// makes, the subjects, bodies and attachment names, and the newsletters' text. demo.js keeps the rest, which is the
// same in every language: who sends what and when, the flags, the attachments themselves and the threads. A new
// demo profile gets the language Rukoo shows when it is made; one already made keeps its mail.
//
// me is the demo user's name, the name the demo account gets in that language (setup.demo.name). A sender's name is
// here only where it is words rather than a name, such as ANWB's newsletter.

const en = {
  me: 'Demo User',
  folders: { invoices: 'Invoices', travel: 'Travel' },
  // The frame around a newsletter (demo.js newsletter()).
  newsletter: {
    lang: 'en',
    browser: 'View email in browser',
    more: 'Read more',
    footer: 'You are receiving this email because you subscribed.',
    unsubscribe: 'Unsubscribe'
  },
  mail: {
    anwb: {
      from: 'ANWB Newsletter',
      subject: 'Traffic fines in 2027: what you will pay',
      letter: {
        title: 'Driving in low sun: keep your windows clean',
        intro: 'Follow these tips to improve visibility and avoid dangerous situations.',
        items: [
          { title: 'Top 10 cheapest new cars', text: 'These models cost the least to buy and maintain.' },
          { title: 'Traffic fines in 2027: what you will pay', text: 'An overview of the new fines for each offence.' },
          { title: 'Winter tyres: when should you switch?', text: 'Below 7°C, winter tyres offer better grip than summer tyres.' }
        ]
      }
    },
    forward: {
      subject: 'The music industry can\'t agree on AI',
      letter: {
        title: 'Video: 28 Days of OpenAI',
        intro: 'This week in AI: labels split on licensing, new agent benchmarks and a look back at a busy month.',
        items: [
          { title: 'The music industry can\'t agree on AI', text: 'Two major labels signed deals while a third filed suit.' },
          { title: 'Agents in the enterprise', text: 'Why most pilots stall after the demo, and what the successful ones do differently.' }
        ]
      }
    },
    contract: {
      subject: 'Here is another copy of your contract',
      text: 'Dear Demo User,\n\nCustomer number: 2434702\n\nDo you agree to your new contract? The contract confirmation is attached.\n\nGreen regards,\nVandebron',
      file: 'Contract-confirmation.pdf'
    },
    password: {
      subject: 'Your password has changed',
      text: 'Your password has changed.\n\nIf this was not you, contact us immediately.'
    },
    details: {
      subject: 'Your sign-in details have been updated',
      text: 'Your sign-in details have been updated.\n\nYou can now sign in to My Vandebron with your new details.'
    },
    reset: {
      subject: 'How to change your My Vandebron password',
      text: 'How to change your My Vandebron password.\n\nClick the link below to set a new password:\nhttps://example.com/password'
    },
    failed: {
      subject: 'Failed sign-in attempt on your My Vandebron account',
      text: 'Failed sign-in attempt on your My Vandebron account.\n\nWe noticed a failed sign-in attempt. If this was not you, change your password.'
    },
    bencompare: {
      subject: 'Sign in to Bencompare',
      text: 'Your Bencompare account\n\nSign in using the link below. The link is valid for 15 minutes.\nhttps://example.com/sign-in'
    },
    google: {
      subject: 'You updated some of your Google Account details',
      letter: {
        title: 'Your Google Account details have been updated',
        intro: 'You updated some of your Google Account details. If this was you, no action is needed.',
        items: [{ title: 'Security check', text: 'Review recent security activity in your Google Account.' }]
      }
    },
    serus: {
      subject: '5 more exposures ready to review',
      letter: {
        title: '5 more exposures ready to review',
        intro: 'Your email may be exposed in data breaches. Unlock all now or review the ones below.',
        items: [
          { title: 'Myspace (High)', text: 'Account data exposed in a historic breach.' },
          { title: 'Wbgames (Low)', text: 'Account e-mail address exposed.' },
          { title: 'Adobe (High)', text: 'E-mail address and password hint exposed.' }
        ]
      }
    },
    call: {
      subject: 'Call on Thursday',
      text: 'Hi!\n\nShall we have a call on Thursday at 10:00 to discuss the proposal? I have attached the latest version.\n\nBest,\nSanne',
      file: 'Proposal-v3.pdf'
    },
    ns: {
      subject: 'Your travel summary for September',
      text: 'Your travel summary for September is ready in My NS.\n\nTotal distance travelled: 412 km.'
    },
    bol: {
      subject: 'Your parcel is on its way',
      text: 'Good news! Your parcel is on its way and will arrive tomorrow between 13:00 and 16:00.'
    },
    dinnerReply: {
      subject: 'Re: Dinner on Saturday',
      text: 'Great, I will book a table for 19:30. See you on Saturday!\n\n> Saturday works for me too.'
    },
    tax: {
      from: 'Dutch Tax Administration',
      subject: 'You have a new message',
      text: 'You have a new message in your inbox on MijnOverheid.'
    },
    callReply: {
      subject: 'Re: Call on Thursday',
      text: 'Thursday at 10:00 works for me. I will call you.\n\nSent from my PC'
    },
    dinner: {
      subject: 'Dinner on Saturday',
      text: 'Saturday works for me too. Could you book a table?'
    },
    question: {
      subject: 'Question about my contract',
      text: 'Good afternoon,\n\nCould you send the contract again? I have not received it.\n\nKind regards,\nDemo User'
    },
    quote: { subject: 'Quote request', text: 'Hello,\n\nI would like to request a quote for' },
    holiday: { subject: 'Holiday ideas', text: 'Lisbon? Porto?' },
    notes: { subject: 'Notes', text: 'Action items:\n- send the proposal\n- create a schedule' },
    promo: { subject: 'Last chance: 50% off', text: 'Today only: half price.' },
    ziggo: {
      subject: 'Your invoice for October',
      text: 'Your invoice for October is ready. The amount of €54.95 will be debited around the 28th.',
      file: 'Invoice-October.pdf'
    },
    klm: {
      subject: 'Your booking to Lisbon',
      text: 'Thank you for your booking. Booking reference: QX7P2L.\nDeparture: 14 November, 07:15 from Amsterdam Schiphol.'
    }
  }
};

// The Belastingdienst writes "u", as it does; everyone else writes "je", as Rukoo does.
const nl = {
  me: 'Demo Gebruiker',
  folders: { invoices: 'Facturen', travel: 'Reizen' },
  newsletter: {
    lang: 'nl',
    browser: 'Bekijk deze e-mail in je browser',
    more: 'Lees meer',
    footer: 'Je ontvangt deze e-mail omdat je je hebt aangemeld.',
    unsubscribe: 'Afmelden'
  },
  mail: {
    anwb: {
      from: 'ANWB Nieuwsbrief',
      subject: 'Verkeersboetes in 2027: dit ga je betalen',
      letter: {
        title: 'Rijden met laagstaande zon: houd je ramen schoon',
        intro: 'Met deze tips zie je beter en voorkom je gevaarlijke situaties.',
        items: [
          { title: 'Top 10 goedkoopste nieuwe auto\'s', text: 'Deze modellen zijn het goedkoopst in aanschaf en onderhoud.' },
          { title: 'Verkeersboetes in 2027: dit ga je betalen', text: 'Een overzicht van de nieuwe boetes per overtreding.' },
          { title: 'Winterbanden: wanneer stap je over?', text: 'Onder 7°C hebben winterbanden meer grip dan zomerbanden.' }
        ]
      }
    },
    forward: {
      subject: 'De muziekindustrie is het niet eens over AI',
      letter: {
        title: 'Video: 28 dagen OpenAI',
        intro: 'Deze week in AI: labels verdeeld over licenties, nieuwe benchmarks voor agents en een terugblik op een drukke maand.',
        items: [
          { title: 'De muziekindustrie is het niet eens over AI', text: 'Twee grote labels sloten een deal, een derde stapte naar de rechter.' },
          { title: 'Agents in het bedrijfsleven', text: 'Waarom de meeste pilots na de demo vastlopen, en wat de geslaagde anders doen.' }
        ]
      }
    },
    contract: {
      subject: 'Hier is nog een kopie van je contract',
      text: 'Beste Demo Gebruiker,\n\nKlantnummer: 2434702\n\nGa je akkoord met je nieuwe contract? De contractbevestiging zit in de bijlage.\n\nGroene groet,\nVandebron',
      file: 'Contractbevestiging.pdf'
    },
    password: {
      subject: 'Je wachtwoord is gewijzigd',
      text: 'Je wachtwoord is gewijzigd.\n\nWas jij dit niet? Neem dan meteen contact met ons op.'
    },
    details: {
      subject: 'Je inloggegevens zijn bijgewerkt',
      text: 'Je inloggegevens zijn bijgewerkt.\n\nJe kunt nu met je nieuwe gegevens inloggen op Mijn Vandebron.'
    },
    reset: {
      subject: 'Zo wijzig je je wachtwoord voor Mijn Vandebron',
      text: 'Zo wijzig je je wachtwoord voor Mijn Vandebron.\n\nKlik op de link hieronder om een nieuw wachtwoord in te stellen:\nhttps://example.com/password'
    },
    failed: {
      subject: 'Mislukte inlogpoging op je Mijn Vandebron-account',
      text: 'Mislukte inlogpoging op je Mijn Vandebron-account.\n\nWe zagen een mislukte inlogpoging. Was jij dit niet? Wijzig dan je wachtwoord.'
    },
    bencompare: {
      subject: 'Inloggen bij Bencompare',
      text: 'Je Bencompare-account\n\nLog in via de link hieronder. De link is 15 minuten geldig.\nhttps://example.com/sign-in'
    },
    google: {
      subject: 'Je hebt gegevens van je Google-account bijgewerkt',
      letter: {
        title: 'De gegevens van je Google-account zijn bijgewerkt',
        intro: 'Je hebt gegevens van je Google-account bijgewerkt. Was jij dit, dan hoef je niets te doen.',
        items: [{ title: 'Beveiligingscheck', text: 'Bekijk de recente beveiligingsactiviteit in je Google-account.' }]
      }
    },
    serus: {
      subject: 'Nog 5 datalekken om te bekijken',
      letter: {
        title: 'Nog 5 datalekken om te bekijken',
        intro: 'Je e-mailadres is mogelijk gelekt bij datalekken. Ontgrendel ze nu allemaal of bekijk de lekken hieronder.',
        items: [
          { title: 'Myspace (hoog)', text: 'Accountgegevens gelekt bij een oud datalek.' },
          { title: 'Wbgames (laag)', text: 'E-mailadres van het account gelekt.' },
          { title: 'Adobe (hoog)', text: 'E-mailadres en wachtwoordhint gelekt.' }
        ]
      }
    },
    call: {
      subject: 'Bellen op donderdag',
      text: 'Hoi!\n\nZullen we donderdag om 10:00 bellen over het voorstel? De nieuwste versie zit in de bijlage.\n\nGroet,\nSanne',
      file: 'Voorstel-v3.pdf'
    },
    ns: {
      subject: 'Je reisoverzicht van september',
      text: 'Je reisoverzicht van september staat klaar in Mijn NS.\n\nTotaal gereisde afstand: 412 km.'
    },
    bol: {
      subject: 'Je pakket is onderweg',
      text: 'Goed nieuws! Je pakket is onderweg en komt morgen tussen 13:00 en 16:00.'
    },
    dinnerReply: {
      subject: 'Re: Etentje op zaterdag',
      text: 'Top, ik reserveer een tafel om 19:30. Tot zaterdag!\n\n> Zaterdag komt mij ook goed uit.'
    },
    tax: {
      from: 'Belastingdienst',
      subject: 'Er staat een nieuw bericht voor u klaar',
      text: 'Er staat een nieuw bericht voor u klaar in uw Berichtenbox op MijnOverheid.'
    },
    callReply: {
      subject: 'Re: Bellen op donderdag',
      text: 'Donderdag om 10:00 komt goed uit. Ik bel je dan.\n\nVerzonden vanaf mijn pc'
    },
    dinner: {
      subject: 'Etentje op zaterdag',
      text: 'Zaterdag komt mij ook goed uit. Kun jij een tafel reserveren?'
    },
    question: {
      subject: 'Vraag over mijn contract',
      text: 'Goedemiddag,\n\nKunnen jullie het contract nog een keer sturen? Ik heb het niet ontvangen.\n\nMet vriendelijke groet,\nDemo Gebruiker'
    },
    quote: { subject: 'Offerteaanvraag', text: 'Hallo,\n\nIk wil graag een offerte aanvragen voor' },
    holiday: { subject: 'Vakantie-ideeën', text: 'Lissabon? Porto?' },
    notes: { subject: 'Aantekeningen', text: 'Actiepunten:\n- het voorstel sturen\n- een planning maken' },
    promo: { subject: 'Laatste kans: 50% korting', text: 'Alleen vandaag: halve prijs.' },
    ziggo: {
      subject: 'Je factuur van oktober',
      text: 'Je factuur van oktober staat klaar. Het bedrag van € 54,95 wordt rond de 28e afgeschreven.',
      file: 'Factuur-oktober.pdf'
    },
    klm: {
      subject: 'Je boeking naar Lissabon',
      text: 'Bedankt voor je boeking. Boekingscode: QX7P2L.\nVertrek: 14 november, 07:15 vanaf Amsterdam Schiphol.'
    }
  }
};

const TEXT = { en, nl };

// The language a seed is worded in: language itself, or English for a language without its own words.
const demoLanguage = (language) => (Object.hasOwn(TEXT, language) ? language : 'en');

// The words for a language; English for a language without its own.
const demoText = (language) => TEXT[demoLanguage(language)];

module.exports = { TEXT, demoText, demoLanguage };
