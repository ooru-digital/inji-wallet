/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
import React from 'react';
import {
  getFaceAttribute,
  getFaceField,
  getFieldValue,
  getSharedFieldLabels,
  isImageValue,
  photoOrUndefined,
} from './VCUtils';
import {VCFormat} from '../../../shared/VCFormat';
import * as i18n from '../../../i18n';

// Mock dependencies
jest.mock('../../../i18n', () => ({
  getLocalizedField: jest.fn(value => {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) {
      const match = value.find((item: any) => item.language === 'en');
      return match?.value || value[0]?.value || '';
    }
    return value;
  }),
}));

jest.mock('../../VCVerification', () => ({
  VCVerification: jest.fn(() => null),
}));

jest.mock('../../ui', () => ({
  Column: ({children}: any) => <div data-testid="column">{children}</div>,
  Row: ({children}: any) => <div data-testid="row">{children}</div>,
}));

jest.mock('react-native-vector-icons/FontAwesome', () => 'Icon');

// Mock Display class
class MockDisplay {
  getTextColor(color: string) {
    return color;
  }
}

describe('getFieldValue', () => {
  let mockDisplay: MockDisplay;
  let mockProps: any;
  let mockWellknown: any;

  beforeEach(() => {
    mockDisplay = new MockDisplay();
    mockProps = {
      verifiableCredentialData: {
        vcMetadata: {
          isVerified: true,
        },
      },
      vc: {
        credentialRegistry: 'Test Registry',
      },
    };
    mockWellknown = {
      credential_definition: {
        credentialSubject: {},
      },
    };
    jest.clearAllMocks();
  });

  describe('Special field cases', () => {
    it('should return VCVerification component for status field', () => {
      const verifiableCredential = {credentialSubject: {}} as any;

      const result = getFieldValue(
        verifiableCredential,
        'status',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.ldp_vc,
      );

      expect(React.isValidElement(result)).toBe(true);
      expect(result).toHaveProperty('type');
      expect(result).toHaveProperty('props');
    });

    it('should return credential type for idType field', () => {
      mockWellknown.display = [{name: 'National ID', locale: 'en'}];
      const verifiableCredential = {credentialSubject: {}} as any;

      const result = getFieldValue(
        verifiableCredential,
        'idType',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.ldp_vc,
      );

      expect(result).toBe('National ID');
      expect(result).toHaveLength(11);
    });

    it('should return credential registry for credentialRegistry field', () => {
      const verifiableCredential = {credentialSubject: {}} as any;

      const result = getFieldValue(
        verifiableCredential,
        'credentialRegistry',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.ldp_vc,
      );

      expect(result).toBe('Test Registry');
    });

    it('should return formatted address for address field', () => {
      const verifiableCredential = {
        credentialSubject: {
          addressLine1: '123 Main St',
          city: 'TestCity',
          province: 'TestProvince',
          postalCode: '12345',
        },
      } as any;

      const result = getFieldValue(
        verifiableCredential,
        'address',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.ldp_vc,
      );

      expect(i18n.getLocalizedField).toHaveBeenCalledTimes(8);
      expect(result).toBeDefined();
    });
  });

  describe('LDP VC format', () => {
    it('should return localized field value for simple string field', () => {
      const verifiableCredential = {
        credentialSubject: {fullName: 'John Doe'},
      } as any;

      const result = getFieldValue(
        verifiableCredential,
        'fullName',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.ldp_vc,
      );

      expect(result).toBe('John Doe');
      expect(i18n.getLocalizedField).toHaveBeenCalledWith('John Doe');
    });

    it('should join array of simple values with comma', () => {
      const verifiableCredential = {
        credentialSubject: {hobbies: ['Reading', 'Gaming', 'Coding']},
      } as any;

      const result = getFieldValue(
        verifiableCredential,
        'hobbies',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.ldp_vc,
      );

      expect(result).toBe('Reading, Gaming, Coding');
      expect(result.split(', ')).toHaveLength(3);
    });

    it('should handle array of localized objects', () => {
      const verifiableCredential = {
        credentialSubject: {
          languages: [
            {language: 'en', value: 'English'},
            {language: 'fr', value: 'French'},
          ],
        },
      } as any;

      const result = getFieldValue(
        verifiableCredential,
        'languages',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.ldp_vc,
      );

      expect(result).toBe('English');
      expect(i18n.getLocalizedField).toHaveBeenCalledWith([
        {language: 'en', value: 'English'},
        {language: 'fr', value: 'French'},
      ]);
    });

    it('should handle undefined field', () => {
      const verifiableCredential = {credentialSubject: {}} as any;

      const result = getFieldValue(
        verifiableCredential,
        'nonExistentField',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.ldp_vc,
      );

      expect(result).toBeUndefined();
      expect(i18n.getLocalizedField).toHaveBeenCalledWith(undefined);
    });
  });

  describe('MSO MDOC format', () => {
    it('should extract value from namespaced field', () => {
      const verifiableCredential = {
        issuerSigned: {
          nameSpaces: {
            'org.iso.18013.5.1': [
              {
                elementIdentifier: 'given_name',
                elementValue: 'John',
              },
              {
                elementIdentifier: 'family_name',
                elementValue: 'Doe',
              },
            ],
          },
        },
      } as any;

      const result = getFieldValue(
        verifiableCredential,
        'org.iso.18013.5.1~given_name',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.mso_mdoc,
      );

      expect(result).toBe('John');
      expect(result).not.toBe('Doe');
    });

    it('should render complex array values recursively', () => {
      const verifiableCredential = {
        issuerSigned: {
          nameSpaces: {
            'org.iso.18013.5.1': [
              {
                elementIdentifier: 'driving_privileges',
                elementValue: [
                  {issueDate: '2023-01-15', vehicleCategoryCode: 'B'},
                ],
              },
            ],
          },
        },
        disclosedKeys: [],
      } as any;

      const result = getFieldValue(
        verifiableCredential,
        'org.iso.18013.5.1~driving_privileges',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.mso_mdoc,
      );

      expect(React.isValidElement(result)).toBe(true);
      expect(result?.props).toBeDefined();
    });

    it('should render complex object values recursively', () => {
      const verifiableCredential = {
        issuerSigned: {
          nameSpaces: {
            'org.iso.18013.5.1': [
              {
                elementIdentifier: 'driving_privileges',
                elementValue: {
                  issueDate: '2023-01-15',
                  vehicleCategoryCode: 'B',
                },
              },
            ],
          },
        },
        disclosedKeys: [],
      } as any;

      const result = getFieldValue(
        verifiableCredential,
        'org.iso.18013.5.1~driving_privileges',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.mso_mdoc,
      );

      expect(React.isValidElement(result)).toBe(true);
      expect(result?.props).toBeDefined();
    });

    it('should return undefined for field without namespace delimiter', () => {
      const verifiableCredential = {issuerSigned: {nameSpaces: {}}} as any;

      const result = getFieldValue(
        verifiableCredential,
        'simpleField',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.mso_mdoc,
      );

      expect(result).toBeUndefined();
    });
  });

  describe('SD-JWT formats (vc_sd_jwt and dc_sd_jwt)', () => {
    it('should extract nested field value using dot notation', () => {
      const verifiableCredential = {
        fullResolvedPayload: {user: {profile: {name: 'John Doe'}}},
      } as any;

      const result = getFieldValue(
        verifiableCredential,
        'user.profile.name',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.vc_sd_jwt,
      );

      expect(result).toBe('John Doe');
      expect(i18n.getLocalizedField).toHaveBeenCalledWith('John Doe');
    });

    it('should handle array of simple values in SD-JWT', () => {
      const verifiableCredential = {
        fullResolvedPayload: {skills: ['JavaScript', 'TypeScript', 'React']},
      } as any;

      const result = getFieldValue(
        verifiableCredential,
        'skills',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.vc_sd_jwt,
      );

      expect(result).toBe('JavaScript, TypeScript, React');
      expect(result.split(', ')).toEqual(['JavaScript', 'TypeScript', 'React']);
    });

    it('should handle array of localized objects in SD-JWT', () => {
      const verifiableCredential = {
        fullResolvedPayload: {
          title: [
            {language: 'en', value: 'Engineer'},
            {language: 'fr', value: 'Ingénieur'},
          ],
        },
      } as any;

      const result = getFieldValue(
        verifiableCredential,
        'title',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.vc_sd_jwt,
      );

      expect(result).toBe('Engineer');
      expect(result).not.toBe('Ingénieur');
    });

    it('should return null for array of objects without language/value structure', () => {
      const verifiableCredential = {
        fullResolvedPayload: {
          credentials: [
            {id: '1', name: 'Cert1'},
            {id: '2', name: 'Cert2'},
          ],
        },
      } as any;

      const result = getFieldValue(
        verifiableCredential,
        'credentials',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.vc_sd_jwt,
      );

      expect(result).toBeNull();
    });

    it('should return null for object values', () => {
      const verifiableCredential = {
        fullResolvedPayload: {
          address: {street: '123 Main St', city: 'TestCity'},
        },
      } as any;

      const result = getFieldValue(
        verifiableCredential,
        'address',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.vc_sd_jwt,
      );

      expect(result).toBe('');
    });

    it('should handle nested array paths in SD-JWT', () => {
      const verifiableCredential = {
        fullResolvedPayload: {
          users: [{profile: {name: 'John'}}, {profile: {name: 'Jane'}}],
        },
      } as any;

      const result = getFieldValue(
        verifiableCredential,
        'users.profile.name',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.vc_sd_jwt,
      );

      expect(result).toBe('John, Jane');
      expect(result.split(', ')).toEqual(['John', 'Jane']);
    });

    it('should handle undefined nested paths gracefully', () => {
      const verifiableCredential = {fullResolvedPayload: {user: {}}} as any;

      const result = getFieldValue(
        verifiableCredential,
        'user.profile.name',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.vc_sd_jwt,
      );

      expect(result).toBeUndefined();
      expect(i18n.getLocalizedField).toHaveBeenCalledWith(undefined);
    });

    it('should work with dc_sd_jwt format', () => {
      const verifiableCredential = {
        fullResolvedPayload: {issuer: 'Test Issuer'},
      } as any;

      const result = getFieldValue(
        verifiableCredential,
        'issuer',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.dc_sd_jwt,
      );

      expect(result).toBe('Test Issuer');
      expect(i18n.getLocalizedField).toHaveBeenCalledWith('Test Issuer');
    });

    it('should handle null values in path traversal', () => {
      const verifiableCredential = {fullResolvedPayload: {user: null}} as any;

      const result = getFieldValue(
        verifiableCredential,
        'user.profile.name',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.vc_sd_jwt,
      );

      expect(result).toBeNull();
    });

    it('should convert non-string primitive values to string', () => {
      const verifiableCredential = {
        fullResolvedPayload: {age: 30, isActive: true},
      } as any;

      const resultAge = getFieldValue(
        verifiableCredential,
        'age',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.vc_sd_jwt,
      );

      const resultActive = getFieldValue(
        verifiableCredential,
        'isActive',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.vc_sd_jwt,
      );

      expect(resultAge).toBe('30');
      expect(resultActive).toBe('true');
      expect(i18n.getLocalizedField).toHaveBeenCalledWith('30');
      expect(i18n.getLocalizedField).toHaveBeenCalledWith('true');
    });
  });

  describe('Edge cases', () => {
    it('should handle missing credentialSubject', () => {
      const verifiableCredential = {
        credentialSubject: {},
      } as any;

      const result = getFieldValue(
        verifiableCredential,
        'fullName',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.ldp_vc,
      );

      expect(i18n.getLocalizedField).toHaveBeenCalledWith(undefined);
      expect(i18n.getLocalizedField).toHaveBeenCalledTimes(1);
      expect(result).toBeUndefined();
    });

    it('should handle missing fullResolvedPayload in SD-JWT', () => {
      const verifiableCredential = {} as any;

      const result = getFieldValue(
        verifiableCredential,
        'user.name',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.vc_sd_jwt,
      );

      expect(i18n.getLocalizedField).toHaveBeenCalledWith(undefined);
      expect(i18n.getLocalizedField).toHaveBeenCalledTimes(1);
      expect(result).toBeUndefined();
    });

    it('should handle missing props.vc for credentialRegistry', () => {
      const verifiableCredential = {
        credentialSubject: {},
      } as any;

      const propsWithoutVc = {};

      const result = getFieldValue(
        verifiableCredential,
        'credentialRegistry',
        mockWellknown,
        propsWithoutVc,
        mockDisplay as any,
        VCFormat.ldp_vc,
      );

      expect(result).toBeUndefined();
      expect(result).not.toBeNull();
      expect(typeof result).toBe('undefined');
    });

    it('should handle empty array', () => {
      const verifiableCredential = {
        credentialSubject: {
          emptyArray: [],
        },
      } as any;

      const result = getFieldValue(
        verifiableCredential,
        'emptyArray',
        mockWellknown,
        mockProps,
        mockDisplay as any,
        VCFormat.ldp_vc,
      );

      expect(result).toBe('');
      expect(typeof result).toBe('string');
      expect(result).toHaveLength(0);
      expect(result).not.toBeNull();
      expect(result).not.toBeUndefined();
    });
  });
});

describe('getSharedFieldLabels', () => {
  it('lists every credentialSubject field of a W3C credential except its id', () => {
    const credential = {
      credentialSubject: {
        id: 'did:example:holder',
        fullName: [{language: 'en', value: 'Amara Mensah'}],
        dateOfBirth: '1990/01/01',
        face: 'data:image/png;base64,AAAA',
      },
    };
    const wellknown = {
      credential_definition: {
        credentialSubject: {
          fullName: {display: [{locale: 'en', name: 'Full Name'}]},
        },
      },
    };

    expect(
      getSharedFieldLabels(credential, VCFormat.ldp_vc, wellknown),
    ).toEqual(['Full Name', 'Date Of Birth', 'Face']);
  });

  it('lists every element of an mDoc, without the namespace when there is no label', () => {
    const credential = {
      issuerSigned: {
        nameSpaces: {
          'org.iso.18013.5.1': [
            {elementIdentifier: 'family_name'},
            {elementIdentifier: 'portrait'},
          ],
        },
      },
    };
    const wellknown = {
      claims: {
        'org.iso.18013.5.1': {
          family_name: {display: [{locale: 'en', name: 'Last Name'}]},
        },
      },
    };

    expect(
      getSharedFieldLabels(credential, VCFormat.mso_mdoc, wellknown),
    ).toEqual(['Last Name', 'Portrait']);
  });

  it('lists always-visible SD-JWT claims plus only the picked disclosures', () => {
    const credential = {
      fullResolvedPayload: {
        iss: 'https://issuer.example',
        vct: 'IdentityCredential',
        cnf: {},
        given_name: 'Amara',
        address: {street: 'Main St'},
        birthdate: '1990-01-01',
      },
      disclosedKeys: ['address', 'birthdate'],
    };

    expect(
      getSharedFieldLabels(credential, VCFormat.dc_sd_jwt, {claims: {}}, [
        'birthdate',
      ]),
    ).toEqual(['Given Name', 'Birthdate']);
    expect(
      getSharedFieldLabels(credential, VCFormat.dc_sd_jwt, {claims: {}}),
    ).toEqual(['Given Name']);
  });

  it('keeps bracket indexes and wildcards when labeling DCQL path arrays', () => {
    const credential = {
      fullResolvedPayload: {given_name: 'Erika'},
      disclosedKeys: ['nationalities', 'items'],
    };

    expect(
      getSharedFieldLabels(credential, VCFormat.dc_sd_jwt, {claims: {}}, [
        ['nationalities', 1],
        ['items', 0],
        ['items', null],
      ]),
    ).toEqual(['Given Name', 'Nationalities', 'Items', 'Items[*]']);
  });
});

describe('isImageValue', () => {
  const base64Photo = '/9j/' + 'A'.repeat(200);

  it('accepts a data: image URI, a web address and long base64', () => {
    expect(isImageValue('data:image/png;base64,AAAA')).toBe(true);
    expect(isImageValue('https://example.org/photo.jpg')).toBe(true);
    expect(isImageValue(base64Photo)).toBe(true);
    const wrapped = [base64Photo.slice(0, 100), base64Photo.slice(100)].join(
      String.fromCharCode(10),
    );
    expect(isImageValue(wrapped)).toBe(true);
  });

  it('rejects empty values, placeholders and non-strings', () => {
    expect(isImageValue('')).toBe(false);
    expect(isImageValue('data:image/png;base64,')).toBe(false);
    expect(isImageValue('data:image/png;base64,   ')).toBe(false);
    expect(isImageValue('   ')).toBe(false);
    expect(isImageValue('N/A')).toBe(false);
    expect(isImageValue('none')).toBe(false);
    expect(isImageValue(null)).toBe(false);
    expect(isImageValue(undefined)).toBe(false);
    expect(isImageValue(42)).toBe(false);
  });

  // CodeRabbit on #99: a generic data: URI needs base64 data, not just length.
  it('needs real base64 behind a generic data: type', () => {
    const generic = 'data:application/octet-stream;base64,';
    expect(isImageValue(generic + '!'.repeat(100))).toBe(false);
    expect(isImageValue(generic + base64Photo)).toBe(true);
  });
});

describe('getFaceField', () => {
  it('treats a card with an empty photo field as having no photo', () => {
    expect(getFaceField({fullName: 'Jane', face: ''})).toBeNull();
    expect(getFaceField({fullName: 'Jane', photo: 'N/A'})).toBeNull();
  });

  it('still finds a real photo, also when nested or after an empty one', () => {
    const photo = 'data:image/jpeg;base64,/9j/4AAQ';
    expect(getFaceField({face: photo})).toBe(photo);
    expect(getFaceField({person: {portrait: photo}})).toBe(photo);
    expect(getFaceField({face: '', holder: {photo}})).toBe(photo);
  });
});

describe('photoOrUndefined', () => {
  it('keeps a real photo and drops placeholders, so a fallback face needs a photo too', () => {
    const photo = 'data:image/jpeg;base64,/9j/4AAQ';
    expect(photoOrUndefined(photo)).toBe(photo);
    expect(photoOrUndefined('N/A')).toBeUndefined();
    expect(photoOrUndefined('none')).toBeUndefined();
    expect(photoOrUndefined('')).toBeUndefined();
    expect(photoOrUndefined(undefined)).toBeUndefined();
  });
});

describe('isImageValue, photos it must not drop', () => {
  const base64 = '/9j/' + 'A'.repeat(200);

  it('accepts a data URI with a generic or missing type when it carries enough data', () => {
    expect(isImageValue(`data:application/octet-stream;base64,${base64}`)).toBe(
      true,
    );
    expect(isImageValue(`data:;base64,${base64}`)).toBe(true);
    expect(isImageValue('data:application/octet-stream;base64,')).toBe(false);
    expect(isImageValue('data:application/octet-stream;base64,AAAA')).toBe(
      false,
    );
  });

  it('accepts a photo link with a space in it', () => {
    expect(isImageValue('https://host/photos/Jane Doe.jpg')).toBe(true);
    expect(isImageValue('https://')).toBe(false);
  });
});

describe('getFaceAttribute: mdoc portrait stored as bytes', () => {
  // A JPEG's first bytes, then enough data to count as a photo (see isImageValue).
  const JPEG_BYTES = [0xff, 0xd8, 0xff, 0xe0, ...new Array(120).fill(1)];
  const JPEG_DATA_URI = `data:image/jpeg;base64,${Buffer.from(
    JPEG_BYTES,
  ).toString('base64')}`;
  const mdoc = (portrait: unknown) => ({
    processedCredential: {
      issuerSigned: {
        nameSpaces: {
          'org.iso.18013.5.1': [
            {elementIdentifier: 'family_name', elementValue: 'Doe'},
            {elementIdentifier: 'portrait', elementValue: portrait},
          ],
        },
      },
    },
  });

  it('finds a portrait given as a number array', () => {
    expect(getFaceAttribute(mdoc(JPEG_BYTES), VCFormat.mso_mdoc)).toBe(
      JPEG_DATA_URI,
    );
  });

  it('finds a portrait given as a Buffer-shaped object', () => {
    expect(
      getFaceAttribute(
        mdoc({type: 'Buffer', data: JPEG_BYTES}),
        VCFormat.mso_mdoc,
      ),
    ).toBe(JPEG_DATA_URI);
  });

  it('finds a WebP portrait (RIFF, size, then WEBP)', () => {
    const webp = [
      0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1,
    ];
    expect(getFaceAttribute(mdoc(webp), VCFormat.mso_mdoc)).toBe(
      `data:image/webp;base64,${Buffer.from(webp).toString('base64')}`,
    );
  });

  it('finds no photo in RIFF data that is not WebP (e.g. WAV audio)', () => {
    const wav = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45];
    expect(getFaceAttribute(mdoc(wav), VCFormat.mso_mdoc)).toBeNull();
  });

  // ISO 18013-5 allows JPEG 2000 portraits; they used to count as no photo, so no selfie was asked.
  it('finds a JPEG 2000 portrait (JP2 box or raw codestream)', () => {
    const jp2 = [0x00, 0x00, 0x00, 0x0c, 0x6a, 0x50, 0x20, 0x20, 1, 2];
    const j2k = [0xff, 0x4f, 0xff, 0x51, 1, 2];
    expect(getFaceAttribute(mdoc(jp2), VCFormat.mso_mdoc)).toMatch(
      /^data:image\/jp2;base64,/,
    );
    expect(getFaceAttribute(mdoc(j2k), VCFormat.mso_mdoc)).toMatch(
      /^data:image\/jp2;base64,/,
    );
  });

  // A portrait decoded as base64 text showed as a blank image.
  it('gives a portrait decoded as base64 text its data URI', () => {
    const text = Buffer.from(JPEG_BYTES).toString('base64');
    expect(getFaceAttribute(mdoc(text), VCFormat.mso_mdoc)).toBe(JPEG_DATA_URI);
    const urlSafe = text.replace(/\+/g, '-').replace(/\//g, '_');
    expect(getFaceAttribute(mdoc(urlSafe), VCFormat.mso_mdoc)).toBe(
      JPEG_DATA_URI,
    );
  });

  it('leaves a data URI or a link as it is', () => {
    expect(getFaceAttribute(mdoc(JPEG_DATA_URI), VCFormat.mso_mdoc)).toBe(
      JPEG_DATA_URI,
    );
    expect(getFaceAttribute(mdoc('https://x/p.jpg'), VCFormat.mso_mdoc)).toBe(
      'https://x/p.jpg',
    );
  });

  it('finds no photo when the bytes are not an image', () => {
    expect(getFaceAttribute(mdoc([1, 2, 3, 4]), VCFormat.mso_mdoc)).toBeNull();
  });
});
