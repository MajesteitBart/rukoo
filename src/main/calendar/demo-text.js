'use strict';
// The demo calendar's words in each language; demo.js keeps the rest, the same in every language.
const en = {
  calendars: { work: 'Work', birthdays: 'Birthdays' },
  events: {
    standup: { title: 'Stand-up' }, kickoff: { title: 'Roadmap kickoff', location: 'Room 4.12' },
    dinner: { title: 'Dinner with Joris', location: 'Restaurant Breda, Amsterdam' }, piano: { title: 'Piano lesson', location: 'Muziekschool Amsterdam' },
    review: { title: 'Roadmap review', description: 'Walk through the roadmap for next quarter and agree on the top three priorities.' },
    planning: { title: 'Quarterly planning', location: 'Room 4.12', description: 'Planning for the next quarter. Please bring the numbers for your team.\n\nAgenda:\n1. Results this quarter\n2. Budget\n3. Hiring' },
    design: { title: 'Design review' }, vandebron: { title: 'Call with Vandebron' }, lunch: { title: 'Lunch with Sanne', location: 'Café de Jaren, Nieuwe Doelenstraat 20, Amsterdam' },
    dentist: { title: 'Dentist' }, contract: { title: 'Contract review' }, vendor: { title: 'Vendor demo' }, offsite: { title: 'Team offsite' },
    flight: { title: 'KL1691 Amsterdam to Lisbon', location: 'Amsterdam Airport Schiphol' }, followUp: { title: 'Quarterly planning follow-up' }
  }
};
const nl = {
  calendars: { work: 'Werk', birthdays: 'Verjaardagen' },
  events: {
    standup: { title: 'Stand-up' }, kickoff: { title: 'Kick-off roadmap', location: 'Zaal 4.12' },
    dinner: { title: 'Eten met Joris', location: 'Restaurant Breda, Amsterdam' }, piano: { title: 'Pianoles', location: 'Muziekschool Amsterdam' },
    review: { title: 'Roadmapbespreking', description: 'De roadmap voor volgend kwartaal doorlopen en de drie belangrijkste prioriteiten afspreken.' },
    planning: { title: 'Kwartaalplanning', location: 'Zaal 4.12', description: 'Planning voor het volgende kwartaal. Neem de cijfers van je team mee.\n\nAgenda:\n1. Resultaten dit kwartaal\n2. Budget\n3. Werving' },
    design: { title: 'Designreview' }, vandebron: { title: 'Bellen met Vandebron' }, lunch: { title: 'Lunch met Sanne', location: 'Café de Jaren, Nieuwe Doelenstraat 20, Amsterdam' },
    dentist: { title: 'Tandarts' }, contract: { title: 'Contractbespreking' }, vendor: { title: 'Demo leverancier' }, offsite: { title: 'Teamheisessie' },
    flight: { title: 'KL1691 Amsterdam naar Lissabon', location: 'Luchthaven Schiphol' }, followUp: { title: 'Vervolg kwartaalplanning' }
  }
};
const TEXT = { en, nl };
const demoText = (language) => TEXT[language] || TEXT.en;
module.exports = { TEXT, demoText };
