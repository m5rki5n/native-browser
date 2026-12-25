"""Search suggestions from the search engine that is set, for the box on the home page."""

import json
import urllib.parse

import aiohttp

from updates import certificates

# In the order of the SearchEngine setting: Google, Bing, Yahoo, custom, DuckDuckGo
ADDRESSES = ["https://suggestqueries.google.com/complete/search?client=firefox&q=", "https://api.bing.com/osjson.aspx?query=",
             "https://ff.search.yahoo.com/gossip?output=fxjson&command=", "https://duckduckgo.com/ac/?type=list&q=", "https://duckduckgo.com/ac/?type=list&q="]


class Suggestions:
    def __init__(self, addresses=None):
        self.addresses = addresses or ADDRESSES
        self.recent = {}

    async def find(self, query, engine):
        query = " ".join(str(query).split())[:100]
        if len(query) < 2:
            return []
        key = (engine, query.lower())
        if key not in self.recent:
            address = self.addresses[engine if 0 <= engine < len(self.addresses) else 4] + urllib.parse.quote(query)
            # No cookies, so the engine cannot tie these to anyone's account
            async with aiohttp.ClientSession(trust_env=True, timeout=aiohttp.ClientTimeout(total=4), cookie_jar=aiohttp.DummyCookieJar()) as session:
                async with session.get(address, ssl=certificates(), headers={"User-Agent": "Mozilla/5.0"}) as answer:
                    data = json.loads(await answer.text())
            if len(self.recent) > 200:
                self.recent.clear()
            self.recent[key] = [str(text)[:150] for text in data[1] if isinstance(text, str)][:8]
        return self.recent[key]
