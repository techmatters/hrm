/**
 * Copyright (C) 2021-2023 Technology Matters
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see https://www.gnu.org/licenses/.
 */

import { ResourceIndexDocumentMappings } from './resourceIndexDocumentMappings';
import { ResourcesSearchConfiguration } from '../searchConfiguration';

const resourceIndexDocumentMappings: ResourceIndexDocumentMappings = {
  // This is a list of attribute names that should be given higher priority in search results.
  highBoostGlobalFields: ['categories', 'subcategories'],

  mappingFields: {
    id: {
      type: 'keyword',
    },
    isActive: {
      type: 'boolean',
      indexValueGenerator: attribute =>
        attribute.value !== undefined ? Boolean(attribute.value) : true,
    },
    name: {
      type: 'text',
    },
    categories: {
      type: 'keyword',
      isArrayField: true,
      attributeKeyPattern: /^categories(\/.*)?$/,
    },
    subcategories: {
      type: 'keyword',
      isArrayField: true,
      attributeKeyPattern: /^subcategories(\/.*)?$/,
    },
  },
  languageFields: {
    en: {
      type: 'text',
      analyzer: 'rebuilt_english',
    },
  },
};

const filterMappings: ResourcesSearchConfiguration['filterMappings'] = {
  categories: {
    type: 'term',
    targetField: 'categories',
  },
  subcategories: {
    type: 'term',
    targetField: 'subcategories',
  },
  isActive: {
    type: 'custom',
    filterGenerator: value => ({
      bool: {
        must_not: {
          term: { isActive: value },
        },
      },
    }),
  },
};

export default { resourceIndexDocumentMappings, filterMappings };
