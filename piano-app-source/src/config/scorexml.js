/**
 * List of all MusicXML score files
 */
// const base = 'static/xmlscore/'
const ext = '.json'

let scorexml = [
  {
    name: 'Chengdu',
    url: 'static/xmlscore/chengdu.json',
    degree: 5
  },
  {
    name: 'Spirited Away - Always With Me',
    url: 'static/xmlscore/always_with_me.json',
    degree: 4
  },
  {
    name: 'Later',
    url: 'static/xmlscore/later.json',
    degree: 3
  },
  {
    name: 'Love Confession Balloon',
    url: 'static/xmlscore/love_confession_balloon.json',
    degree: 2
  },
  {
    name: 'Dandelion Promise',
    url: 'static/xmlscore/dandelion_promise.json',
    degree: 5
  },
  {
    name: 'Time Boils the Rain',
    url: 'static/xmlscore/time_boils_the_rain.json',
    degree: 4
  },
  {
    name: 'Next Daybreak',
    url: 'static/xmlscore/next_daybreak.json',
    degree: 2
  },
  {
    name: 'Cape No. 7 (1945)',
    url: 'static/xmlscore/cape_no_7.json',
    degree: 3
  }
]

scorexml.forEach(score => {
  score.playing = false
})

export default scorexml
