import { api } from '../shared/api.js'
import { mountAccount } from './app.js'

mountAccount(document.getElementById('account'), api)
