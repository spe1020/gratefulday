import type { WisdomItem } from '../wisdom';

/** Passages that take another's place in the rotation from 2027-01-14.
 * The passage in `replaces` stays in its own file, unedited: saved Wisdom
 * history refers to it, and earlier dates still show it. Each new passage keeps
 * the old one's theme, reading and question, and cites its own section.
 */
export const DAILY_WISDOM_REPLACEMENTS: { replaces: string; item: WisdomItem }[] = [
  {
    replaces: 'epictetus-xl-v2',
    item: {
      id: 'epictetus-xxxv-v2', text: 'When you do anything from a clear judgment that it ought to be done, never shrink from being seen to do it, even though the world should misunderstand it.', author: 'Epictetus',
      source: 'The Enchiridion', era: '2nd century CE', themes: ['character'],
      provenance: { wording: 'translation', credit: 'Thomas W. Higginson', location: 'Section XXXV', url: 'https://www.gutenberg.org/files/45109/45109-h/45109-h.htm' },
      interpretation: 'Other people can help you think. Their approval still cannot settle every choice. There is room to act from what you already know is decent. Tell yourself the truth about a compromise you are considering.',
      prompt: 'What would someone you respect do with the choice in front of you?',
    },
  },
  {
    replaces: 'epictetus-xxx-v2',
    item: {
      id: 'epictetus-li-v2', text: 'Let whatever appears to be the best be to you an inviolable law.', author: 'Epictetus',
      source: 'The Enchiridion', era: '2nd century CE', themes: ['character'],
      provenance: { wording: 'translation', credit: 'Thomas W. Higginson', location: 'Section LI', url: 'https://www.gutenberg.org/files/45109/45109-h/45109-h.htm' },
      interpretation: 'Other people can help you think. Their approval still cannot settle every choice. There is room to act from what you already know is decent. Tell yourself the truth about a compromise you are considering.',
      prompt: 'What would someone you respect do with the choice in front of you?',
    },
  },
  {
    replaces: 'marcus-x-26-v2',
    item: {
      id: 'marcus-vii-22-v2', text: 'It is peculiar to man to love even those who do wrong. And this happens, if when they do wrong it occurs to thee that they are kinsmen, and that they do wrong through ignorance and unintentionally.', author: 'Marcus Aurelius',
      source: 'Meditations', era: '2nd century CE', themes: ['relationships'],
      provenance: { wording: 'translation', credit: 'George Long', location: 'Book VII, 22', url: 'https://www.gutenberg.org/files/6920/6920-h/6920-h.htm' },
      interpretation: 'Kindness is specific. It names what someone did, or what they need, instead of offering a vague good wish. Assume tiredness before you assume malice.',
      prompt: 'Who might need more mercy than advice?',
    },
  },
  {
    replaces: 'laozi-28-v2',
    item: {
      id: 'laozi-79-v2', text: 'In the Way of Heaven, there is no partiality of love; it is always on the side of the good man.', author: 'Laozi',
      source: 'Tao Te Ching', era: 'ancient', themes: ['character'],
      provenance: { wording: 'translation', credit: 'James Legge', location: 'Chapter 79', url: 'https://www.gutenberg.org/files/216/216-h/216-h.htm' },
      interpretation: 'You are training someone by the way you behave, even when that someone is only you. Make the example one you would trust. Make the next choice one you would not need to hide.',
      prompt: 'What is the honest thing to do when it brings no credit?',
    },
  },
  {
    replaces: 'marcus-ix-37-v2',
    item: {
      id: 'marcus-vii-27-v2', text: 'Think not so much of what thou hast not as of what thou hast: but of the things which thou hast select the best, and then reflect how eagerly they would have been sought, if thou hadst them not.', author: 'Marcus Aurelius',
      source: 'Meditations', era: '2nd century CE', themes: ['simplicity'],
      provenance: { wording: 'translation', credit: 'George Long', location: 'Book VII, 27', url: 'https://www.gutenberg.org/files/6920/6920-h/6920-h.htm' },
      interpretation: 'Wanting a little less can make what you have easier to love. Simplicity is room, not punishment. Enjoy something you already own before seeking a better version.',
      prompt: 'What desire could you set down so something you already have can be enjoyed?',
    },
  },
  {
    replaces: 'dhammapada-242-v2',
    item: {
      id: 'dhammapada-118-v2', text: 'If a man does what is good, let him do it again; let him delight in it: happiness is the outcome of good.', author: 'The Dhammapada',
      era: 'ancient', themes: ['character'],
      provenance: { wording: 'translation', credit: 'F. Max Müller', location: 'Verse 118', url: 'https://www.gutenberg.org/files/2017/2017-h/2017-h.htm' },
      interpretation: 'You do not have to announce the kind of person you hope to be. You can spend part of today being that person where nobody is scoring it. Skip the announcement and do the thing.',
      prompt: 'What example are you setting for yourself this afternoon?',
    },
  },
  {
    replaces: 'marcus-vii-36-v2',
    item: {
      id: 'marcus-vii-15-v2', text: 'Whatever any one does or says, I must be good; just as if the gold, or the emerald, or the purple were always saying this, Whatever any one does or says, I must be emerald and keep my color.', author: 'Marcus Aurelius',
      source: 'Meditations', era: '2nd century CE', themes: ['character'],
      provenance: { wording: 'translation', credit: 'George Long', location: 'Book VII, 15', url: 'https://www.gutenberg.org/files/6920/6920-h/6920-h.htm' },
      interpretation: 'Other people can help you think. Their approval still cannot settle every choice. There is room to act from what you already know is decent. Be the example you would trust if you met it in another person.',
      prompt: 'Which belief of yours needs an action attached to it?',
    },
  },
  {
    replaces: 'dhammapada-211-v2',
    item: {
      id: 'dhammapada-223-v2', text: 'Let a man overcome anger by love, let him overcome evil by good; let him overcome the greedy by liberality, the liar by truth!', author: 'The Dhammapada',
      era: 'ancient', themes: ['relationships'],
      provenance: { wording: 'translation', credit: 'F. Max Müller', location: 'Verse 223', url: 'https://www.gutenberg.org/files/2017/2017-h/2017-h.htm' },
      interpretation: 'People are rarely at their best when they are afraid or tired. Meeting them there, without keeping score, is a practical mercy. Choose one person and make their hour slightly easier.',
      prompt: 'What specific kindness is actually available to you today?',
    },
  },
  {
    replaces: 'dhammapada-284-v2',
    item: {
      id: 'dhammapada-6-v2', text: 'The world does not know that we must all come to an end here;—but those who know it, their quarrels cease at once.', author: 'The Dhammapada',
      era: 'ancient', themes: ['relationships'],
      provenance: { wording: 'translation', credit: 'F. Max Müller', location: 'Verse 6', url: 'https://www.gutenberg.org/files/2017/2017-h/2017-h.htm' },
      interpretation: 'A quarrel kept warm in the mind costs more than the original slight. Letting it cool can protect a bond you still want. Assume tiredness before you assume malice.',
      prompt: 'Who might need more mercy than advice?',
    },
  },
  {
    replaces: 'marcus-x-25-v2',
    item: {
      id: 'marcus-xii-17-v2', text: 'If it is not right, do not do it: if it is not true, do not say it.', author: 'Marcus Aurelius',
      source: 'Meditations', era: '2nd century CE', themes: ['character'],
      provenance: { wording: 'translation', credit: 'George Long', location: 'Book XII, 17', url: 'https://www.gutenberg.org/files/6920/6920-h/6920-h.htm' },
      interpretation: 'A principle you will not practice is only a preference. Today is a chance to make one preference into a practice. Do the decent thing in the form nobody will quote.',
      prompt: 'Where would being honest with yourself change what you do?',
    },
  },
  {
    replaces: 'marcus-x-28-v2',
    item: {
      id: 'marcus-vii-73-v2', text: 'When thou hast done a good act and another has received it, why dost thou still look for a third thing besides these, as fools do, either to have the reputation of having done a good act or to obtain a return?', author: 'Marcus Aurelius',
      source: 'Meditations', era: '2nd century CE', themes: ['character'],
      provenance: { wording: 'translation', credit: 'George Long', location: 'Book VII, 73', url: 'https://www.gutenberg.org/files/6920/6920-h/6920-h.htm' },
      interpretation: 'Goodness is a series of unadvertised choices. The next one is usually close at hand. Be the example you would trust if you met it in another person.',
      prompt: 'Which belief of yours needs an action attached to it?',
    },
  },
  {
    replaces: 'dhammapada-308-v2',
    item: {
      id: 'dhammapada-163-v2', text: 'Bad deeds, and deeds hurtful to ourselves, are easy to do; what is beneficial and good, that is very difficult to do.', author: 'The Dhammapada',
      era: 'ancient', themes: ['character'],
      provenance: { wording: 'translation', credit: 'F. Max Müller', location: 'Verse 163', url: 'https://www.gutenberg.org/files/2017/2017-h/2017-h.htm' },
      interpretation: 'Integrity is doing the fitting thing when it will not be quoted. The private version of you is the one that lasts. Let a value cost you something small today.',
      prompt: 'What decent thing can you do without announcing it?',
    },
  },
  {
    replaces: 'marcus-iv-28-v2',
    item: {
      id: 'marcus-iii-7-v2', text: 'Never value anything as profitable to thyself which shall compel thee to break thy promise, to lose thy self-respect, to hate any man, to suspect, to curse, to act the hypocrite, to desire anything which needs walls and curtains.', author: 'Marcus Aurelius',
      source: 'Meditations', era: '2nd century CE', themes: ['character'],
      provenance: { wording: 'translation', credit: 'George Long', location: 'Book III, 7', url: 'https://www.gutenberg.org/files/6920/6920-h/6920-h.htm' },
      interpretation: 'A principle you will not practice is only a preference. Today is a chance to make one preference into a practice. Choose the action you would respect in someone else.',
      prompt: 'What compromise would you rather not explain later?',
    },
  },
  {
    replaces: 'epictetus-xx-v2',
    item: {
      id: 'epictetus-xx-v3', text: 'Try, therefore, in the first place, not to be bewildered by appearances. For if you once gain time and respite, you will more easily command yourself.', author: 'Epictetus',
      source: 'The Enchiridion', era: '2nd century CE', themes: ['perspective'],
      provenance: { wording: 'translation', credit: 'Thomas W. Higginson', location: 'Section XX', url: 'https://www.gutenberg.org/files/45109/45109-h/45109-h.htm' },
      interpretation: 'Not every disturbance lives in the facts. Some of it lives in the verdict you have already passed. Retell one event in a single plain sentence, without the verdict.',
      prompt: 'What are you taking personally that you could treat as a task?',
    },
  },
  {
    replaces: 'marcus-v-30-v2',
    item: {
      id: 'marcus-viii-59-v2', text: 'Men exist for the sake of one another. Teach them then or bear with them.', author: 'Marcus Aurelius',
      source: 'Meditations', era: '2nd century CE', themes: ['relationships'],
      provenance: { wording: 'translation', credit: 'George Long', location: 'Book VIII, 59', url: 'https://www.gutenberg.org/files/6920/6920-h/6920-h.htm' },
      interpretation: 'A quarrel kept warm in the mind costs more than the original slight. Letting it cool can protect a bond you still want. Assume tiredness before you assume malice.',
      prompt: 'Who might need more mercy than advice?',
    },
  },
];
