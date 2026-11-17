<script setup lang="ts">
import { ref } from "vue";
interface Reward { id: number; name: string }
const page = ref(1);
const result = ref({ total: 1, list: [{ id: 1, name: "Reward" }] });
</script>
<template>
  <input v-model="page" type="number">
  <output>{{ result.total }}</output>
  <ul>
    <li v-for="reward in result.list" :key="reward.id">{{ reward.name }}</li>
  </ul>
</template>
