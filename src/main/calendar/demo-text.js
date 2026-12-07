'use strict';

// The words of the demo calendar, in each language Rukoo has: the names of its Work and Birthdays calendars, and the
// sample events' titles, places and descriptions. demo.js keeps the rest, which is the same in every language: when
// each event is, who organises it, who comes and how they answered. A key here names one sample event there. Places
// that are names, such as a restaurant's address, stay as they are.

const en = {
  calendars: { work: 'Work', birthdays: 'Birthdays' },
  events: {
    standup: { title: 'Stand-up' },
    kickoff: { title: 'Roadmap kickoff', location: 'Room 4.12' },
    dinner: { title: 'Dinner with Joris', location: 'Restaurant Breda, Amsterdam' },
    piano: { title: 'Piano lesson', location: 'Muziekschool Amsterdam' },
    review: {
      title: 'Roadmap review',
      description: 'Walk through the roadmap for next quarter and agree on the top three priorities.'
    },
    planning: {
      title: 'Quarterly planning',
      location: 'Room 4.12',
      description: 'Planning for the next quarter. Please bring the numbers for your team.\n\nAgenda:\n1. Results this quarter\n2. Budget\n3. Hiring'
    },
    design: { title: 'Design review' },
    vandebron: { title: 'Call with Vandebron' },
    lunch: { title: 'Lunch with Sanne', location: 'Café de Jaren, Nieuwe Doelenstraat 20, Amsterdam' },
    dentist: { title: 'Dentist' },
    contract: { title: 'Contract review' },
    vendor: { title: 'Vendor demo' },
    offsite: { title: 'Team offsite' },
    flight: { title: 'KL1691 Amsterdam to Lisbon', location: 'Amsterdam Airport Schiphol' },
    followUp: { title: 'Quarterly planning follow-up' }
  }
};

const nl = {
  calendars: { work: 'Werk', birthdays: 'Verjaardagen' },
  events: {
    standup: { title: 'Stand-up' },
    kickoff: { title: 'Kick-off roadmap', location: 'Zaal 4.12' },
    dinner: { title: 'Eten met Joris', location: 'Restaurant Breda, Amsterdam' },
    piano: { title: 'Pianoles', location: 'Muziekschool Amsterdam' },
    review: {
      title: 'Roadmapbespreking',
      description: 'De roadmap voor volgend kwartaal doorlopen en de drie belangrijkste prioriteiten afspreken.'
    },
    planning: {
      title: 'Kwartaalplanning',
      location: 'Zaal 4.12',
      description: 'Planning voor het volgende kwartaal. Neem de cijfers van je team mee.\n\nAgenda:\n1. Resultaten dit kwartaal\n2. Budget\n3. Werving'
    },
    design: { title: 'Designreview' },
    vandebron: { title: 'Bellen met Vandebron' },
    lunch: { title: 'Lunch met Sanne', location: 'Café de Jaren, Nieuwe Doelenstraat 20, Amsterdam' },
    dentist: { title: 'Tandarts' },
    contract: { title: 'Contractbespreking' },
    vendor: { title: 'Demo leverancier' },
    offsite: { title: 'Teamheisessie' },
    flight: { title: 'KL1691 Amsterdam naar Lissabon', location: 'Luchthaven Schiphol' },
    followUp: { title: 'Vervolg kwartaalplanning' }
  }
};

const TEXT = { en, nl };

// The words for a language; English for a language without its own.
const demoText = (language) => TEXT[language] || TEXT.en;

module.exports = { TEXT, demoText };
