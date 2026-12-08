import { describe, expect, it } from 'vitest';
import { pickRecording } from './pick';

const page = (english: string, rest = '') =>
  `{{also|Grumpy}}\n==English==\n\n===Etymology===\nfrom grump\n\n===Pronunciation===\n${english}\n\n===Adjective===\n# irritable\n${rest}`;

describe('pickRecording', () => {
  it('keeps the American recording', () => {
    const text = page(
      '* {{IPA|en|/ˈɡɹʌmpi/}}\n** {{audio|en|LL-Q1860 (eng)-Someone-grumpy.wav|a=Southern England}}\n** {{audio|en|en-us-grumpy.ogg|a=US}}',
    );
    expect(pickRecording(text)).toEqual({ file: 'en-us-grumpy.ogg', accent: 'us' });
  });

  it('takes the first recording when none is American', () => {
    const text = page(
      '** {{audio|en|LL-Q1860 (eng)-Vealhurl-wary.wav|a=Southern England}}\n** {{audio|en|En-au-wary.ogg}}',
    );
    expect(pickRecording(text)).toEqual({
      file: 'LL-Q1860 (eng)-Vealhurl-wary.wav',
      accent: 'uk',
    });
  });

  it('reads the accent from the file name when there is no a=', () => {
    expect(pickRecording(page('* {{audio|en|En-au-knack.ogg|Audio}}'))).toEqual({
      file: 'En-au-knack.ogg',
      accent: 'au',
    });
    expect(pickRecording(page('* {{audio|en|en-uk-knack.ogg}}'))?.accent).toBe('uk');
    expect(pickRecording(page('* {{audio|en|en-us-knack.ogg}}'))).toEqual({
      file: 'en-us-knack.ogg',
      accent: 'us',
    });
  });

  it('reads General American and RP from a=, among other labels', () => {
    expect(pickRecording(page('* {{audio|en|Knack 1.ogg|a=Canada,GA}}'))?.accent).toBe('us');
    expect(pickRecording(page('* {{audio|en|Knack 2.ogg|a=RP}}'))?.accent).toBe('uk');
    expect(pickRecording(page('* {{audio|en|Knack 3.ogg|a=General Australian}}'))?.accent).toBe(
      'au',
    );
  });

  it('calls any other accent other', () => {
    expect(pickRecording(page('* {{audio|en|Knack-ie.ogg|a=Ireland}}'))).toEqual({
      file: 'Knack-ie.ogg',
      accent: 'other',
    });
  });

  it('only reads the English section', () => {
    const text =
      '==English==\n===Pronunciation===\n* {{IPA|en|/x/}}\n\n==Dutch==\n===Pronunciation===\n* {{audio|nl|Nl-wary.ogg|a=US}}\n* {{audio|en|En-us-wary.ogg}}';
    expect(pickRecording(text)).toBeNull();
  });

  it('returns null without an English section or a recording', () => {
    expect(pickRecording('==French==\n* {{audio|fr|Fr-chat.ogg}}')).toBeNull();
    expect(pickRecording(page('* {{IPA|en|/ˈwɛəɹi/}}'))).toBeNull();
    expect(pickRecording('')).toBeNull();
  });

  it('trims the file name', () => {
    expect(pickRecording(page('* {{audio|en| en-us-hunch.ogg |a=US}}'))?.file).toBe(
      'en-us-hunch.ogg',
    );
  });
});
