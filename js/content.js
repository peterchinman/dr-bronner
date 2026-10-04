/* Editorial content, independent of grid placement.
   Every pool also includes the original HTML as the "original" candidate.
   Add complete alternatives here; the fitter never slices or invents text.
   IDs are stable for debugging and to keep choices steady across small resizes.

   A candidate is { id, text } or { id, parts: [{ text, id? }] }.
   A part with { original: true } includes the unchanged original passage.
   Parts preserve in-page destinations when a passage changes. No raw HTML.
   Intro/features/footer alternatives are starter edits. Story alternatives
   are explicitly marked excerpts of the supplied passage. Poetry is locked
   to the supplied words until more editorial alternatives are added. */
export const contentPools = {
  intro: [
    {
      id: "short",
      text: "Peter Chinman spent 8 years writing poems for strangers in public in NYC. More than 10,000 people. One sign: “ASK ME FOR A POEM”.",
    },
    {
      id: "medium",
      text: "Peter Chinman (b. 1990) spent 8 years writing poems for strangers in public in NYC. His sign said “ASK ME FOR A POEM”. He wrote poems for more than 10,000 people.",
    },
  ],
  topics: [
    {
      id: "expanded",
      text: "Language and the body. God and death. Sex and soil. Cities and strangers. Meter and distance. Desire and physics. Light and love.",
    },
    {
      id: "short",
      text: "Language, body, cities, strangers, desire, physics, light, love.",
    },
    {
      id: "medium",
      text: "Language, God, body, death, soil, cities, strangers, desire, light, love.",
    },
  ],
  features: [
    {
      id: "expanded",
      parts: [
        { text: "Featuring: " },
        { id: "poems", text: "PDFs of a book of poems. A public journal archive. The Holy Mold archive. Stories from eight years of writing poems for strangers in public in NYC, with more than 10,000 people. " },
        { id: "sculptures", text: "Ceramic sculptures. " },
        { id: "software", text: "A rhyme and meter Rust library. A random word generator." },
      ],
    },
    {
      id: "short",
      parts: [
        { text: "Featuring: " },
        { id: "poems", text: "Poems and journals. " },
        { id: "sculptures", text: "Ceramic sculptures. " },
        { id: "software", text: "Rhyme and meter tools. A random word generator." },
      ],
    },
    {
      id: "medium",
      parts: [
        { text: "Featuring: " },
        { id: "poems", text: "Poem PDFs. Public journal and Holy Mold archives. " },
        { id: "sculptures", text: "Ceramic sculptures. " },
        { id: "software", text: "A rhyme and meter Rust library. A random word generator." },
      ],
    },
  ],
  story: [
    {
      id: "with-context",
      parts: [
        { text: "A story from Peter Chinman’s eight years writing poems for strangers in public in NYC: " },
        { original: true },
      ],
    },
    {
      id: "corner-excerpt",
      text: "“I was sleeping next to the church, and I woke up and I had nothing to do and nothing to eat so I was playing some gee-tar on the corner, and some lady in a huge hat came by and she asked if I’d like to have breakfast with her. […]”",
    },
    {
      id: "breakfast-excerpt",
      text: "“I was sleeping next to the church, and I woke up and I had nothing to do and nothing to eat so I was playing some gee-tar on the corner, and some lady in a huge hat came by and she asked if I’d like to have breakfast with her. And I say, Sure would, but I’m trying to raise up another twenty dollars. […]”",
    },
    {
      id: "twenty-dollars-excerpt",
      text: "“I was sleeping next to the church, and I woke up and I had nothing to do and nothing to eat so I was playing some gee-tar on the corner, and some lady in a huge hat came by and she asked if I’d like to have breakfast with her. And I say, Sure would, but I’m trying to raise up another twenty dollars. And she rolls me out a crisp 20 from a big ole wad in her purse she’s says Pack it up. […]”",
    },
    {
      id: "diner-excerpt",
      text: "“I was sleeping next to the church, and I woke up and I had nothing to do and nothing to eat so I was playing some gee-tar on the corner, and some lady in a huge hat came by and she asked if I’d like to have breakfast with her. And I say, Sure would, but I’m trying to raise up another twenty dollars. And she rolls me out a crisp 20 from a big ole wad in her purse she’s says Pack it up. And we’re walking on the street and she’s asking me What’d your mom do? and Was I a sezzarian or a vaginal birth? and we get to the diner and I order a big steak breakfast.” […]",
    },
    {
      id: "train-crossing-excerpt",
      text: "“I was sleeping next to the church, and I woke up and I had nothing to do and nothing to eat so I was playing some gee-tar on the corner, and some lady in a huge hat came by and she asked if I’d like to have breakfast with her. And I say, Sure would, but I’m trying to raise up another twenty dollars. And she rolls me out a crisp 20 from a big ole wad in her purse she’s says Pack it up. And we’re walking on the street and she’s asking me What’d your mom do? and Was I a sezzarian or a vaginal birth? and we get to the diner and I order a big steak breakfast.” He smiles as wide as a train crossing. […]",
    },
  ],
  footer: [
    { id: "byline", text: "Brought to you by Peter Chinman" },
  ],
};
