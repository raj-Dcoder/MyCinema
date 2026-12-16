import assert from 'node:assert/strict'

import {
  extractWatchPageChannels,
  findBrowseEndpointChannel,
  normalizeHandle,
} from './focusTubeChannels'

// 1. Nested browseEndpoint extraction inside collaboration / command wrappers
const nestedCollabNode = {
  runs: [
    {
      text: 'RE Vlogs and 2 more',
      navigationEndpoint: {
        showDialogCommand: {
          content: {
            dialogViewModel: {
              listItems: [
                {
                  listItemViewModel: {
                    rendererContext: {
                      commandContext: {
                        onTap: {
                          innertubeCommand: {
                            browseEndpoint: {
                              browseId: 'UC1111111111111111111111',
                              canonicalBaseUrl: '/@REvlogs',
                            },
                          },
                        },
                      },
                    },
                  },
                },
              ],
            },
          },
        },
      },
    },
  ],
}
const nestedFound = findBrowseEndpointChannel(nestedCollabNode)
assert.equal(nestedFound?.channelId, 'UC1111111111111111111111')
assert.equal(nestedFound?.handle, '@REvlogs')

// 2. Watch page extraction resolves primary channel + all collaborating channels
const fakeInitialData = {
  contents: {
    twoColumnWatchNextResults: {
      results: {
        results: {
          contents: [
            {
              videoSecondaryInfoRenderer: {
                owner: {
                  videoOwnerRenderer: {
                    title: { runs: [{ text: 'RE Vlogs and 2 more' }] },
                    navigationEndpoint: {
                      showDialogCommand: {
                        content: {
                          dialogViewModel: {
                            customContent: {
                              listViewModel: {
                                listItems: [
                                  {
                                    listItemViewModel: {
                                      title: { content: 'RE Vlogs' },
                                      subtitle: { content: '@REvlogs · 500K subscribers' },
                                      leadingAccessory: {
                                        avatarViewModel: {
                                          image: { sources: [{ url: 'https://yt3.ggpht.com/re.jpg' }] },
                                        },
                                      },
                                      rendererContext: {
                                        commandContext: {
                                          onTap: {
                                            innertubeCommand: {
                                              browseEndpoint: {
                                                browseId: 'UC1111111111111111111111',
                                                canonicalBaseUrl: '/@REvlogs',
                                              },
                                            },
                                          },
                                        },
                                      },
                                    },
                                  },
                                  {
                                    listItemViewModel: {
                                      title: { content: 'Collab Two' },
                                      subtitle: { content: '@CollabTwo · 120K subscribers' },
                                      leadingAccessory: {
                                        avatarViewModel: {
                                          image: { sources: [{ url: '//yt3.ggpht.com/c2.jpg' }] },
                                        },
                                      },
                                      rendererContext: {
                                        commandContext: {
                                          onTap: {
                                            innertubeCommand: {
                                              browseEndpoint: {
                                                browseId: 'UC2222222222222222222222',
                                                canonicalBaseUrl: '/@CollabTwo',
                                              },
                                            },
                                          },
                                        },
                                      },
                                    },
                                  },
                                ],
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          ],
        },
      },
    },
  },
}

const extracted = extractWatchPageChannels(fakeInitialData, {
  channelId: 'UC1111111111111111111111',
  author: 'RE Vlogs',
})
assert.equal(extracted.channelId, 'UC1111111111111111111111')
assert.equal(extracted.channelTitle, 'RE Vlogs')
assert.equal(extracted.channelHandle, '@REvlogs')
assert.equal(extracted.collaborators.length, 2)
assert.equal(extracted.collaborators[1].channelId, 'UC2222222222222222222222')
assert.equal(extracted.collaborators[1].handle, '@CollabTwo')
assert.equal(extracted.collaborators[1].avatarUrl, 'https://yt3.ggpht.com/c2.jpg')

assert.equal(normalizeHandle('/@SomeCreator'), '@SomeCreator')
assert.equal(normalizeHandle('/channel/UC1111111111111111111111'), null)

console.log('focusTubeChannels assertions passed')
