<script setup lang="ts">
import { ref } from "vue";
import type { Form, Result, Reward } from "../models";
import data from "../mock/data.json";
const rewards = ref<Reward[]>(data);
const form = ref<Form>({ selectedId: 1, internalUnused: "local" });
const response = await axios.get<Result>("/rewards", { params: { pageSize: 20 } });
async function submit() {
  return axios.post("/select", { selectedId: form.value.selectedId });
}
</script>
<template>
  <input v-model="form.selectedId" type="number">
  <output>{{ response.total }}</output>
  <ul>
    <li v-for="reward in rewards" :key="reward.rewardId">
      {{ reward.name }}
      <span v-if="reward.detail">{{ reward.detail.label }}</span>
    </li>
  </ul>
</template>
