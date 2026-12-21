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
      secondaryResults: {
        secondaryResults: {
          results: [
            {
              lockupViewModel: {
                metadata: {
                  listItemViewModel: {
                    title: { content: 'Unrelated Sidebar Channel' },
                    subtitle: { content: '@Unrelated · 999K subscribers' },
                    rendererContext: {
                      commandContext: {
                        onTap: {
                          innertubeCommand: {
                            browseEndpoint: {
                              browseId: 'UC9999999999999999999999',
                              canonicalBaseUrl: '/@Unrelated',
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
assert.equal(extracted.collaborators.some((c) => c.channelId === 'UC9999999999999999999999'), false)
assert.equal(extracted.collaborators[1].channelId, 'UC2222222222222222222222')
assert.equal(extracted.collaborators[1].handle, '@CollabTwo')
assert.equal(extracted.collaborators[1].avatarUrl, 'https://yt3.ggpht.com/c2.jpg')

assert.equal(normalizeHandle('/@SomeCreator'), '@SomeCreator')
assert.equal(normalizeHandle('/channel/UC1111111111111111111111'), null)
assert.equal(normalizeHandle('\u200e\u2068@AarySethi\u2069 • \u2068407K subscribers\u2069'), '@AarySethi')

// 3. Modern YouTube collab layout: rendererContext has accessibilityContext only,
// browseEndpoint lives in title.commandRuns & leadingAccessory.avatarViewModel.endpoint
const modernCollabData = {
  contents: {
    twoColumnWatchNextResults: {
      results: {
        results: {
          contents: [
            {
              videoSecondaryInfoRenderer: {
                owner: {
                  videoOwnerRenderer: {
                    attributedTitle: { content: 'Aary Gaming and Aary Vlogs' },
                    navigationEndpoint: {
                      showDialogCommand: {
                        panelLoadingStrategy: {
                          inlineContent: {
                            dialogViewModel: {
                              customContent: {
                                listViewModel: {
                                  listItems: [
                                    {
                                      listItemViewModel: {
                                        title: {
                                          content: 'Aary Gaming',
                                          commandRuns: [{ onTap: { innertubeCommand: { browseEndpoint: { browseId: 'UC14ZjjOkH8fCJemLg09L5GA', canonicalBaseUrl: '/channel/UC14ZjjOkH8fCJemLg09L5GA' } } } }],
                                        },
                                        subtitle: { content: '\u200e\u2068@AaryGaming96\u2069 • \u20684.81K subscribers\u2069' },
                                        leadingAccessory: {
                                          avatarViewModel: {
                                            image: { sources: [{ url: 'https://yt3.ggpht.com/a1.jpg' }] },
                                            endpoint: { innertubeCommand: { browseEndpoint: { browseId: 'UC14ZjjOkH8fCJemLg09L5GA', canonicalBaseUrl: '/@AaryGaming96' } } },
                                          },
                                        },
                                        rendererContext: {
                                          accessibilityContext: { label: 'Aary Gaming' },
                                        },
                                      },
                                    },
                                    {
                                      listItemViewModel: {
                                        title: {
                                          content: 'Aary Vlogs',
                                          commandRuns: [{ onTap: { innertubeCommand: { browseEndpoint: { browseId: 'UCJDi0rEMsc3dsF3H18p3XIQ', canonicalBaseUrl: '/channel/UCJDi0rEMsc3dsF3H18p3XIQ' } } } }],
                                        },
                                        subtitle: { content: '\u200e\u2068@AarySethi\u2069 • \u2068407K subscribers\u2069' },
                                        leadingAccessory: {
                                          avatarViewModel: {
                                            image: { sources: [{ url: 'https://yt3.ggpht.com/a2.jpg' }] },
                                            endpoint: { innertubeCommand: { browseEndpoint: { browseId: 'UCJDi0rEMsc3dsF3H18p3XIQ', canonicalBaseUrl: '/@AarySethi' } } },
                                          },
                                        },
                                        rendererContext: {
                                          accessibilityContext: { label: 'Aary Vlogs' },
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
            },
          ],
        },
      },
    },
  },
}

const modernExtracted = extractWatchPageChannels(modernCollabData, {
  channelId: 'UC14ZjjOkH8fCJemLg09L5GA',
  author: 'Aary Gaming',
})
assert.equal(modernExtracted.collaborators.length, 2)
assert.equal(modernExtracted.collaborators[0].channelId, 'UC14ZjjOkH8fCJemLg09L5GA')
assert.equal(modernExtracted.collaborators[0].title, 'Aary Gaming')
assert.equal(modernExtracted.collaborators[0].handle, '@AaryGaming96')
assert.equal(modernExtracted.collaborators[1].channelId, 'UCJDi0rEMsc3dsF3H18p3XIQ')
assert.equal(modernExtracted.collaborators[1].title, 'Aary Vlogs')
assert.equal(modernExtracted.collaborators[1].handle, '@AarySethi')
assert.equal(modernExtracted.collaborators[1].avatarUrl, 'https://yt3.ggpht.com/a2.jpg')

console.log('focusTubeChannels assertions passed')
