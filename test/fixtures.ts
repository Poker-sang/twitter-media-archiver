export const tweet = {
  __typename: 'Tweet', rest_id: '2055627113588498853',
  core: { user_results: { result: { core: { screen_name: 'example_user', name: 'Example' } } } },
  legacy: { created_at: 'Sat May 16 10:00:00 +0000 2026', extended_entities: { media: [
    { type: 'photo', media_key: 'p', media_url_https: 'https://pbs.twimg.com/media/test.jpg' },
    { type: 'video', media_key: 'v', video_info: { variants: [
      { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/test.m3u8' },
      { content_type: 'video/mp4', bitrate: 128, url: 'https://video.twimg.com/low.mp4' },
      { content_type: 'video/mp4', bitrate: 1024, url: 'https://video.twimg.com/high.mp4?tag=12' },
    ] } },
  ] } },
};
export const response = { data: { user: { result: { timeline: { timeline: { instructions: [
  { type: 'TimelineAddEntries', entries: [{ entryId: 'tweet-2055627113588498853', sortIndex: '123', content: {
    entryType: 'TimelineTimelineItem', itemContent: { __typename: 'TimelineTweet', itemType: 'TimelineTweet', tweet_results: { result: tweet } },
  } }] },
  { type: 'TimelineTerminateTimeline', direction: 'Bottom' },
] } } } } } };
